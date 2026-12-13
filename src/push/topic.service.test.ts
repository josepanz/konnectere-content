import { describe, expect, it, vi } from 'vitest';
import type { FcmMessaging } from '../channels/push.providers.js';
import { FcmPushProvider } from '../channels/push.providers.js';
import type { ProviderCatalog } from '../channels/types.js';
import { buildServices } from '../../test/support/services.js';

const caller = { callerId: 'crm', sourceService: 'crm' };

function fcm(overrides: Partial<FcmMessaging> = {}) {
  const messaging: FcmMessaging = {
    send: vi.fn(() => Promise.resolve('id')),
    subscribeToTopic: vi.fn((tokens: string[]) =>
      Promise.resolve({ successCount: tokens.length, failureCount: 0 }),
    ),
    unsubscribeFromTopic: vi.fn((tokens: string[]) =>
      Promise.resolve({ successCount: tokens.length, failureCount: 0 }),
    ),
    ...overrides,
  };
  return messaging;
}
const withFcm = (messaging: FcmMessaging) =>
  buildServices({ PUSH_PROVIDERS: 'fcm', FCM_CREDENTIALS_JSON: '{}' }, {
    push: { fcm: () => new FcmPushProvider({}, messaging) },
  } as Partial<ProviderCatalog>);

describe('push por tópicos (FCM)', () => {
  it('envía a un tópico, queda en el ledger y es idempotente', async () => {
    const messaging = fcm();
    const s = withFcm(messaging);
    const msg = { topic: 'novedades', title: 'Hola', body: 'Cuerpo', link: '/x', data: { n: 1 } };
    const first = await s.topics.send(msg, 'topic-key-0001', caller);
    expect(first).toMatchObject({
      created: true,
      result: { status: 'ACCEPTED', provider: 'fcm', channel: 'push' },
    });
    expect(messaging.send).toHaveBeenCalledWith({
      topic: 'novedades',
      notification: { title: 'Hola', body: 'Cuerpo' },
      data: { link: '/x', n: '1' },
    });
    expect(s.repo.messages[0]?.recipient).toBe('topic:novedades');
    const again = await s.topics.send(msg, 'topic-key-0001', caller);
    expect(again).toMatchObject({ created: false, result: { replayed: true } });
    expect(messaging.send).toHaveBeenCalledTimes(1);
    await expect(s.topics.send({ ...msg, body: 'otro' }, 'topic-key-0001', caller)).rejects.toThrow(
      /contenido distinto/,
    );
  });

  it('mapea rechazo definitivo y caída del proveedor', async () => {
    const bad = withFcm(
      fcm({
        send: vi.fn(() =>
          Promise.reject(Object.assign(new Error('x'), { code: 'messaging/invalid-argument' })),
        ),
      }),
    );
    expect(
      (await bad.topics.send({ topic: 't', title: 'a', body: 'b' }, 'topic-key-0002', caller))
        .result.status,
    ).toBe('REJECTED');
    const down = withFcm(fcm({ send: vi.fn(() => Promise.reject(new Error('net'))) }));
    expect(
      (await down.topics.send({ topic: 't', title: 'a', body: 'b' }, 'topic-key-0003', caller))
        .result.status,
    ).toBe('UNAVAILABLE');
  });

  it('suscribe y desuscribe los tokens FCM de los usuarios (solo kind fcm)', async () => {
    const messaging = fcm();
    const s = withFcm(messaging);
    await s.repo.addPushSubscription({
      userId: 'u1',
      kind: 'fcm',
      target: 'tok-1-abcdefghij',
      subscription: null,
    });
    await s.repo.addPushSubscription({
      userId: 'u1',
      kind: 'webpush',
      target: 'https://push.example.test/x',
      subscription: null,
    });
    await s.repo.addPushSubscription({
      userId: 'u2',
      kind: 'fcm',
      target: 'tok-2-abcdefghij',
      subscription: null,
    });
    expect(await s.topics.subscribe('novedades', ['u1', 'u2', 'u1'])).toEqual({
      topic: 'novedades',
      tokens: 2,
      success: 2,
      failure: 0,
    });
    expect(messaging.subscribeToTopic).toHaveBeenCalledWith(
      ['tok-1-abcdefghij', 'tok-2-abcdefghij'],
      'novedades',
    );
    expect(await s.topics.unsubscribe('novedades', ['u1'])).toMatchObject({ tokens: 1 });
    await expect(s.topics.subscribe('novedades', ['sin-tokens'])).rejects.toThrow(
      /no tienen tokens FCM/,
    );
  });

  it('sin FCM configurado responde 503', async () => {
    const s = buildServices();
    await expect(
      s.topics.send({ topic: 't', title: 'a', body: 'b' }, 'topic-key-0004', caller),
    ).rejects.toThrow(/FCM no configurado/);
    await expect(s.topics.subscribe('t', ['u1'])).rejects.toThrow(/FCM no configurado/);
  });

  it('divide las altas en lotes de 1000 tokens', async () => {
    const messaging = fcm();
    const provider = new FcmPushProvider({}, messaging);
    const tokens = Array.from({ length: 2500 }, (_, i) => `tok-${i}`);
    expect(await provider.topics.subscribe('t', tokens)).toEqual({ success: 2500, failure: 0 });
    expect(messaging.subscribeToTopic).toHaveBeenCalledTimes(3);
  });
});

describe('push: dispositivos compartidos y logout', () => {
  it('el mismo endpoint de otro usuario invalida la suscripción anterior (no se reasigna en silencio)', async () => {
    const s = buildServices();
    const target = 'https://push.example.test/endpoint-compartido';
    const a = await s.repo.addPushSubscription({
      userId: 'ana',
      kind: 'webpush',
      target,
      subscription: { endpoint: target },
    });
    expect(a.invalidated).toBe(0);
    const b = await s.repo.addPushSubscription({
      userId: 'beto',
      kind: 'webpush',
      target,
      subscription: { endpoint: target },
    });
    expect(b.invalidated).toBe(1);
    expect(await s.repo.listPushSubscriptions(['ana'])).toEqual([]);
    expect(await s.repo.listPushSubscriptions(['beto'])).toHaveLength(1);
    // el mismo usuario re-suscribiendo no invalida nada
    expect(
      (
        await s.repo.addPushSubscription({
          userId: 'beto',
          kind: 'webpush',
          target,
          subscription: { endpoint: target },
        })
      ).invalidated,
    ).toBe(0);
  });

  it('desuscribe por sesión, por dispositivo y todas', async () => {
    const s = buildServices();
    const add = (target: string, sessionHash: string, deviceId?: string) =>
      s.repo.addPushSubscription({
        userId: 'ana',
        kind: 'fcm',
        target,
        subscription: null,
        sessionHash,
        ...(deviceId ? { deviceId } : {}),
      });
    await add('tok-aaaaaaaaaa', 'S1', 'dev-1-aaaa');
    await add('tok-bbbbbbbbbb', 'S1');
    await add('tok-cccccccccc', 'S2', 'dev-2-aaaa');
    await add('tok-dddddddddd', 'S3');
    expect(await s.repo.removePushSubscriptionsWhere('ana', { sessionHash: 'S1' })).toBe(2);
    expect(await s.repo.removePushSubscriptionsWhere('ana', { deviceId: 'dev-2-aaaa' })).toBe(1);
    expect(await s.repo.removePushSubscriptionsWhere('ana', { target: 'tok-dddddddddd' })).toBe(1);
    expect(await s.repo.removePushSubscriptionsWhere('ana', {})).toBe(0);
    await add('tok-eeeeeeeeee', 'S9');
    expect(await s.repo.removeAllPushSubscriptions('ana')).toBe(1);
  });
});
