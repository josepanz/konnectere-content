import { describe, expect, it, vi } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { MemoryContentRepository } from '../../test/support/memory.repository.js';
import { isSafePushEndpoint } from './push.controller.js';
import { PresenceService } from './presence.service.js';
import {
  LocalPubSub,
  RedisPubSub,
  STREAM_CHANNEL,
  type RedisPubSubClient,
  type StreamEnvelope,
} from './stream.hub.js';

describe('NotificationService', () => {
  it('pagina por cursor (más nuevas primero) y filtra no leídas', async () => {
    const s = buildServices();
    for (let i = 0; i < 5; i += 1) {
      await s.notifications.createFor(['u1'], {
        title: `n${i}`,
        body: 'b',
        category: 'c',
        severity: 'info',
        link: null,
        data: null,
        messageId: null,
      });
    }
    await s.notifications.createFor(['u2'], {
      title: 'otro',
      body: 'b',
      category: 'c',
      severity: 'warning',
      link: '/x',
      data: { a: 1 },
      messageId: null,
    });
    const p1 = await s.notifications.list('u1', { limit: 2 });
    expect(p1.items.map((n) => n.title)).toEqual(['n4', 'n3']);
    expect(p1.items[0]).toMatchObject({ readAt: null, severity: 'info' });
    expect(p1.items[0]).not.toHaveProperty('link');
    const p2 = await s.notifications.list('u1', { limit: 2, cursor: p1.nextCursor as string });
    const p3 = await s.notifications.list('u1', { limit: 2, cursor: p2.nextCursor as string });
    expect([...p2.items, ...p3.items].map((n) => n.title)).toEqual(['n2', 'n1', 'n0']);
    expect(p3.nextCursor).toBeNull();
    await s.notifications.markRead('u1', p1.items[0]?.id as string);
    expect((await s.notifications.list('u1', { unread: true })).items).toHaveLength(4);
    expect(await s.notifications.unreadCount('u1')).toBe(4);
    expect((await s.notifications.list('u2', {})).items[0]).toMatchObject({
      link: '/x',
      data: { a: 1 },
    });
    await expect(s.notifications.list('u1', { cursor: '???' })).rejects.toThrow(/cursor/);
    expect((await s.notifications.list('u1', { limit: 9999 })).items).toHaveLength(5);
  });
  it('markRead / readAll / remove emiten eventos y respetan al dueño', async () => {
    const s = buildServices();
    const seen: StreamEnvelope[] = [];
    await s.pubsub.subscribe((e) => seen.push(e));
    const [n] = await s.notifications.createFor(['u1'], {
      title: 't',
      body: 'b',
      category: 'c',
      severity: 'info',
      link: null,
      data: null,
      messageId: null,
    });
    seen.length = 0;
    await expect(s.notifications.markRead('intruso', n?.id as string)).rejects.toThrow(
      /no encontrada/,
    );
    await s.notifications.markRead('u1', n?.id as string);
    expect(seen.map((e) => e.event)).toEqual(['notification.read', 'unread-count']);
    expect(seen[0]?.data).toEqual({ id: n?.id });
    expect(seen[1]?.data).toEqual({ count: 0 });
    await s.notifications.markAllRead('u1');
    await expect(s.notifications.remove('intruso', n?.id as string)).rejects.toThrow(
      /no encontrada/,
    );
    await s.notifications.remove('u1', n?.id as string);
    expect(s.repo.notifications).toHaveLength(0);
  });
});

describe('StreamHub', () => {
  it('entrega sólo al usuario destino y respeta el máximo de conexiones', async () => {
    const s = buildServices({ SSE_MAX_CONNECTIONS_PER_USER: '2' });
    await s.hub.onModuleInit();
    const a = vi.fn();
    const b = vi.fn();
    const offA = s.hub.listen('u1', a);
    s.hub.listen('u2', b);
    await s.hub.emit({ userId: 'u1', event: 'unread-count', data: { count: 1 } });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect(s.hub.isFull('u1')).toBe(false);
    s.hub.listen('u1', vi.fn());
    expect(s.hub.isFull('u1')).toBe(true);
    offA();
    expect(s.hub.connections('u1')).toBe(1);
    await s.hub.onModuleDestroy();
    await s.hub.emit({ userId: 'u1', event: 'unread-count', data: { count: 2 } });
    expect(a).toHaveBeenCalledTimes(1);
  });
});

describe('RedisPubSub', () => {
  function fakeRedis() {
    const handlers: ((channel: string, message: string) => void)[] = [];
    const client: RedisPubSubClient = {
      publish: vi.fn((channel: string, message: string) => {
        for (const h of handlers) h(channel, message);
        return Promise.resolve(1);
      }),
      subscribe: vi.fn().mockResolvedValue(1),
      unsubscribe: vi.fn().mockResolvedValue(1),
      on: vi.fn((_e: 'message', l: (c: string, m: string) => void) => handlers.push(l)),
      quit: vi.fn().mockResolvedValue('OK'),
    };
    return { client, handlers };
  }
  it('publica por el canal y entrega a los suscriptores; ignora canales ajenos y JSON inválido', async () => {
    const pub = fakeRedis();
    const sub = fakeRedis();
    const pubsub = new RedisPubSub(pub.client, sub.client);
    const received: StreamEnvelope[] = [];
    const close = await pubsub.subscribe((e) => received.push(e));
    expect(sub.client.subscribe).toHaveBeenCalledWith(STREAM_CHANNEL);
    const envelope: StreamEnvelope = { userId: 'u1', event: 'unread-count', data: { count: 3 } };
    await pubsub.publish(envelope);
    expect(pub.client.publish).toHaveBeenCalledWith(STREAM_CHANNEL, JSON.stringify(envelope));
    sub.handlers[0]?.(STREAM_CHANNEL, JSON.stringify(envelope));
    sub.handlers[0]?.('otro', JSON.stringify(envelope));
    sub.handlers[0]?.(STREAM_CHANNEL, '{no-json');
    expect(received).toEqual([envelope]);
    await close();
    expect(sub.client.unsubscribe).toHaveBeenCalled();
    expect(sub.client.quit).toHaveBeenCalled();
    expect(pub.client.quit).toHaveBeenCalled();
  });
  it('LocalPubSub entrega y permite cerrar', async () => {
    const local = new LocalPubSub();
    const handler = vi.fn();
    const close = await local.subscribe(handler);
    await local.publish({ userId: 'u', event: 'unread-count', data: { count: 1 } });
    await close();
    await local.publish({ userId: 'u', event: 'unread-count', data: { count: 2 } });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('PresenceService', () => {
  it('registra al usuario con throttling', async () => {
    const repo = new MemoryContentRepository();
    const spy = vi.spyOn(repo, 'touchUser');
    const presence = new PresenceService(repo);
    await presence.touch({ userId: 'u', permissions: ['a:b.c'] }, 1000);
    await presence.touch({ userId: 'u', permissions: ['a:b.c'] }, 2000);
    await presence.touch({ userId: 'u', permissions: ['a:b.c'] }, 70_000);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('isSafePushEndpoint (anti SSRF)', () => {
  it.each([
    ['https://fcm.googleapis.com/fcm/send/abc', true],
    ['https://updates.push.services.mozilla.com/wpush/v2/x', true],
    ['http://fcm.googleapis.com/x', false],
    ['https://127.0.0.1/x', false],
    ['https://[::1]/x', false],
    ['https://10.0.0.5/x', false],
    ['https://localhost/x', false],
    ['https://intranet/x', false],
    ['https://svc.internal/x', false],
    ['https://user:pw@push.example.test/x', false],
    ['not a url', false],
  ])('%s => %s', (url, expected) => {
    expect(isSafePushEndpoint(url)).toBe(expected);
  });
});
