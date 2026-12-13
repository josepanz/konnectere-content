import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/app-config.js';
import { testEnv } from '../../test/support/env.js';
import { defaultCatalog } from './catalog.js';
import { LogEmailProvider, SmtpEmailProvider, type MailTransport } from './email.providers.js';
import {
  type FcmMessaging,
  FcmPushProvider,
  LogPushProvider,
  WebPushProvider,
  type WebPushClient,
} from './push.providers.js';
import { ChannelRegistry, deliverPush, deliverWithFallback } from './registry.js';
import { fillTemplate, HttpSmsProvider, LogSmsProvider, readPath } from './sms.providers.js';
import type { DeliveryResult, EmailProvider, PushProvider, PushTarget } from './types.js';

const smtpConfig = { host: 'localhost', port: 1025, secure: false };

describe('SmtpEmailProvider', () => {
  const transport = (impl: MailTransport['sendMail']): MailTransport => ({
    sendMail: impl,
    verify: vi.fn().mockResolvedValue(true),
  });

  it('envía con from por defecto y html opcional', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<m1>' });
    const provider = new SmtpEmailProvider(smtpConfig, 'A <a@x.test>', transport(sendMail));
    const result = await provider.send({
      to: 'b@x.test',
      subject: 's',
      text: 't',
      html: '<p>t</p>',
    });
    expect(result).toEqual({ outcome: 'accepted', providerMessageId: '<m1>' });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'A <a@x.test>', html: '<p>t</p>' }),
    );
    await provider.send({ to: 'b@x.test', subject: 's', text: 't', from: 'z@x.test' });
    expect(sendMail.mock.calls[1]?.[0]).toMatchObject({ from: 'z@x.test' });
    expect(sendMail.mock.calls[1]?.[0]).not.toHaveProperty('html');
    await expect(provider.verify()).resolves.toBeUndefined();
  });
  it('clasifica errores: 5xx/EENVELOPE rechazado; el resto no disponible', async () => {
    const fail = (error: object) =>
      new SmtpEmailProvider(
        smtpConfig,
        'f',
        transport(() => Promise.reject(Object.assign(new Error('boom\nx'), error))),
      );
    expect(
      (await fail({ responseCode: 550 }).send({ to: 'a@b.c', subject: 's', text: 't' })).outcome,
    ).toBe('rejected');
    expect(
      (await fail({ code: 'EENVELOPE' }).send({ to: 'a@b.c', subject: 's', text: 't' })).outcome,
    ).toBe('rejected');
    const transient = await fail({ code: 'ECONNREFUSED' }).send({
      to: 'a@b.c',
      subject: 's',
      text: 't',
    });
    expect(transient).toEqual({ outcome: 'unavailable', reason: 'boom x' });
    expect(
      (await fail({ responseCode: 421 }).send({ to: 'a@b.c', subject: 's', text: 't' })).outcome,
    ).toBe('unavailable');
  });
  it('crea el transporte real de nodemailer sin conectar', () => {
    const provider = new SmtpEmailProvider({ ...smtpConfig, user: 'u', pass: 'p' }, 'f');
    expect(provider.id).toBe('smtp');
  });
});

describe('providers log', () => {
  it('aceptan sin enviar', async () => {
    expect(
      (await new LogEmailProvider().send({ to: 'a@b.c', subject: 's', text: 't' })).outcome,
    ).toBe('accepted');
    expect((await new LogSmsProvider().send({ to: '+595981000000', text: 't' })).outcome).toBe(
      'accepted',
    );
    const push = new LogPushProvider();
    expect(push.supports()).toBe(true);
    expect(
      await push.send({ title: 't', body: 'b' }, [{ id: '1', kind: 'fcm', target: 'x' }]),
    ).toEqual({ '1': 'accepted' });
  });
});

describe('HttpSmsProvider', () => {
  const base = {
    url: 'https://sms.example.test/send',
    method: 'POST' as const,
    headers: { authorization: 'Bearer t' },
    bodyTemplate: { to: '{to}', message: { text: '{text}' }, tags: ['x-{to}'], n: 1 },
    idPath: 'data.id',
    timeoutMs: 1000,
  };

  it('fillTemplate sustituye sólo en strings y no rompe el JSON con valores raros', () => {
    const out = fillTemplate(base.bodyTemplate, { to: '+595', text: 'he said "hi" $& {to}' });
    expect(out).toEqual({
      to: '+595',
      message: { text: 'he said "hi" $& {to}' },
      tags: ['x-+595'],
      n: 1,
    });
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });
  it('readPath', () => {
    expect(readPath({ a: { b: 7 } }, 'a.b')).toBe(7);
    expect(readPath({ a: 1 }, 'a.b')).toBeUndefined();
    expect(readPath(null, 'a')).toBeUndefined();
  });
  it('2xx acepta y extrae el id; headers y body armados', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: { id: 'abc' } }), { status: 200 }));
    const result = await new HttpSmsProvider(base, fetchImpl).send({ to: '+595', text: 'hola' });
    expect(result).toEqual({ outcome: 'accepted', providerMessageId: 'abc' });
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      authorization: 'Bearer t',
      'content-type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toMatchObject({
      to: '+595',
      message: { text: 'hola' },
    });
  });
  it('2xx sin JSON o sin id igual acepta', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('ok', { status: 202 }));
    expect(await new HttpSmsProvider(base, fetchImpl).send({ to: '+595', text: 'x' })).toEqual({
      outcome: 'accepted',
    });
  });
  it.each([
    [400, 'rejected'],
    [422, 'rejected'],
    [408, 'unavailable'],
    [429, 'unavailable'],
    [503, 'unavailable'],
  ])('HTTP %i => %s', async (status, outcome) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('', { status }));
    expect(
      (await new HttpSmsProvider(base, fetchImpl).send({ to: '+595', text: 'x' })).outcome,
    ).toBe(outcome);
  });
  it('red caída => unavailable; sin URL => unavailable', async () => {
    const down = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    expect(await new HttpSmsProvider(base, down).send({ to: '+595', text: 'x' })).toEqual({
      outcome: 'unavailable',
      reason: 'ECONNRESET',
    });
    const { url: _url, ...noUrl } = base;
    expect((await new HttpSmsProvider(noUrl, down).send({ to: '+595', text: 'x' })).outcome).toBe(
      'unavailable',
    );
  });
});

describe('WebPushProvider', () => {
  const targets: PushTarget[] = ['ok', 'gone', 'bad', 'down'].map((id) => ({
    id,
    kind: 'webpush',
    target: `https://push.example.test/${id}`,
  }));
  it('mapea códigos HTTP: 404/410 gone, 4xx rejected, resto unavailable', async () => {
    const codes: Record<string, number | undefined> = { gone: 410, bad: 400, down: 503 };
    const client: WebPushClient = {
      setVapidDetails: vi.fn(),
      sendNotification: vi.fn((sub: { endpoint: string }) => {
        const code = codes[sub.endpoint.split('/').pop() as string];
        return code
          ? Promise.reject(Object.assign(new Error('x'), { statusCode: code }))
          : Promise.resolve({});
      }),
    };
    const provider = new WebPushProvider(
      { publicKey: 'p', privateKey: 'q', subject: 'mailto:a@b.c' },
      client,
    );
    expect(client.setVapidDetails).toHaveBeenCalledWith('mailto:a@b.c', 'p', 'q');
    expect(provider.supports('webpush')).toBe(true);
    expect(provider.supports('fcm')).toBe(false);
    expect(await provider.send({ title: 't', body: 'b' }, targets)).toEqual({
      ok: 'accepted',
      gone: 'gone',
      bad: 'rejected',
      down: 'unavailable',
    });
    const networkError: WebPushClient = {
      setVapidDetails: vi.fn(),
      sendNotification: vi.fn().mockRejectedValue(new Error('net')),
    };
    const p2 = new WebPushProvider({ publicKey: 'p', privateKey: 'q', subject: 's' }, networkError);
    expect(await p2.send({ title: 't', body: 'b' }, [targets[0] as PushTarget])).toEqual({
      ok: 'unavailable',
    });
  });
  it('exige claves VAPID', () => {
    expect(
      () =>
        new WebPushProvider(
          { subject: 's' },
          { setVapidDetails: vi.fn(), sendNotification: vi.fn() },
        ),
    ).toThrow(/VAPID/);
  });
});

describe('FcmPushProvider', () => {
  const targets: PushTarget[] = ['ok', 'gone', 'arg', 'down'].map((id) => ({
    id,
    kind: 'fcm',
    target: `tok-${id}`,
  }));
  it('mapea errores de FCM', async () => {
    const codes: Record<string, string> = {
      'tok-gone': 'messaging/registration-token-not-registered',
      'tok-arg': 'messaging/invalid-argument',
      'tok-down': 'messaging/internal-error',
    };
    const send = vi.fn((m: { token?: string; topic?: string }) =>
      codes[m.token ?? '']
        ? Promise.reject(Object.assign(new Error('x'), { code: codes[m.token ?? ''] }))
        : Promise.resolve('id'),
    );
    const provider = new FcmPushProvider({}, fcmFake(send));
    expect(provider.supports('fcm')).toBe(true);
    expect(
      await provider.send({ title: 't', body: 'b', link: '/x', data: { n: 1 } }, targets),
    ).toEqual({
      ok: 'accepted',
      gone: 'gone',
      arg: 'rejected',
      down: 'unavailable',
    });
    expect(send.mock.calls[0]?.[0]).toMatchObject({ data: { link: '/x', n: '1' } });
  });
  it('falla al construirse si firebase-admin no está instalado (dependencia opcional)', () => {
    expect(() => new FcmPushProvider({}, undefined, () => false)).toThrow(
      /firebase-admin no está instalado.*WITH_FCM=true/,
    );
    // con un cliente inyectado no hace falta el paquete
    expect(() => new FcmPushProvider({}, fcmFake(vi.fn()), () => false)).not.toThrow();
    expect(() => new FcmPushProvider({}, undefined, () => true)).not.toThrow();
  });
  it('sin credenciales queda unavailable (no rompe)', async () => {
    const provider = new FcmPushProvider({});
    expect(await provider.send({ title: 't', body: 'b' }, [targets[0] as PushTarget])).toEqual({
      ok: 'unavailable',
    });
    const missingFile = new FcmPushProvider({ credentialsFile: '/no/existe.json' });
    expect(await missingFile.send({ title: 't', body: 'b' }, [targets[0] as PushTarget])).toEqual({
      ok: 'unavailable',
    });
  });
});

/** Cliente FCM falso (envío, tópicos y alta/baja de tokens). */
const fcmFake = (send: unknown): FcmMessaging => ({
  send: send as FcmMessaging['send'],
  subscribeToTopic: vi.fn(() => Promise.resolve({ successCount: 1, failureCount: 0 })),
  unsubscribeFromTopic: vi.fn(() => Promise.resolve({ successCount: 1, failureCount: 0 })),
});

const email = (id: string, result: DeliveryResult | Error): EmailProvider => ({
  id,
  send: () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)),
});

describe('deliverWithFallback', () => {
  it('pasa al siguiente ante unavailable o excepción y corta en accepted', async () => {
    const chain = [
      email('a', { outcome: 'unavailable', reason: 'x' }),
      email('b', new Error('boom')),
      email('c', { outcome: 'accepted' }),
      email('d', { outcome: 'accepted' }),
    ];
    expect(
      await deliverWithFallback(chain, (p) => p.send({ to: 'a', subject: 's', text: 't' })),
    ).toEqual({ result: { outcome: 'accepted' }, provider: 'c' });
  });
  it('un rechazo definitivo corta la cadena', async () => {
    const chain = [
      email('a', { outcome: 'rejected', reason: 'no' }),
      email('b', { outcome: 'accepted' }),
    ];
    expect(
      (await deliverWithFallback(chain, (p) => p.send({ to: 'a', subject: 's', text: 't' })))
        .provider,
    ).toBe('a');
  });
  it('cadena agotada o vacía => unavailable', async () => {
    const exhausted = await deliverWithFallback(
      [email('a', { outcome: 'unavailable', reason: 'caído' })],
      (p) => p.send({ to: 'a', subject: 's', text: 't' }),
    );
    expect(exhausted).toMatchObject({
      result: { outcome: 'unavailable', reason: 'caído' },
      provider: 'a',
    });
    expect(
      (await deliverWithFallback([], () => Promise.reject(new Error('n')))).result.reason,
    ).toBe('no_provider_configured');
  });
});

describe('deliverPush', () => {
  const subs: PushTarget[] = [
    { id: 'w1', kind: 'webpush', target: 'e1' },
    { id: 'w2', kind: 'webpush', target: 'e2' },
    { id: 'f1', kind: 'fcm', target: 't1' },
  ];
  const provider = (
    id: string,
    kinds: string[],
    results: Record<string, 'accepted' | 'rejected' | 'unavailable' | 'gone'> | Error,
  ): PushProvider => ({
    id,
    supports: (k) => kinds.includes(k),
    send: (_p, targets) =>
      results instanceof Error
        ? Promise.reject(results)
        : Promise.resolve(
            Object.fromEntries(targets.map((t) => [t.id, results[t.id] ?? 'accepted'])),
          ),
  });

  it('cada suscripción va a su provider; gone se reporta; unavailable cae al siguiente', async () => {
    const out = await deliverPush(
      [
        provider('webpush', ['webpush'], { w1: 'gone', w2: 'unavailable' }),
        provider('fcm', ['fcm'], {}),
        provider('log', ['webpush', 'fcm'], {}),
      ],
      { title: 't', body: 'b' },
      subs,
    );
    expect(out.gone).toEqual(['w1']);
    expect(out.accepted).toBe(2); // f1 por fcm, w2 por el fallback log
    expect(out.delivered).toEqual(['fcm', 'log']);
    expect(out.unavailable).toBe(0);
  });
  it('excepción del provider => unavailable; sin providers aplicables => todo unavailable', async () => {
    const boom = await deliverPush(
      [provider('webpush', ['webpush'], new Error('x'))],
      { title: 't', body: 'b' },
      subs.slice(0, 1),
    );
    expect(boom).toMatchObject({ accepted: 0, unavailable: 1 });
    const none = await deliverPush([], { title: 't', body: 'b' }, subs);
    expect(none.unavailable).toBe(3);
  });
  it('cuenta rechazados', async () => {
    const out = await deliverPush(
      [provider('webpush', ['webpush'], { w1: 'rejected' })],
      { title: 't', body: 'b' },
      subs.slice(0, 1),
    );
    expect(out).toMatchObject({ rejected: 1, accepted: 0 });
  });
});

describe('ChannelRegistry / catálogo', () => {
  it('arma las cadenas en el orden configurado', () => {
    const config = loadConfig(
      testEnv({
        EMAIL_PROVIDERS: 'smtp,log',
        SMTP_HOST: 'localhost',
        SMS_PROVIDERS: 'log,http',
        SMS_HTTP_URL: 'https://x.test/s',
        PUSH_PROVIDERS: 'log',
      }),
    );
    const registry = new ChannelRegistry(config, defaultCatalog(config));
    expect(registry.email.map((p) => p.id)).toEqual(['smtp', 'log']);
    expect(registry.sms.map((p) => p.id)).toEqual(['log', 'http']);
    expect(registry.push.map((p) => p.id)).toEqual(['log']);
  });
  it('construye webpush y fcm del catálogo', () => {
    const config = loadConfig(
      testEnv({
        PUSH_PROVIDERS: 'webpush,fcm',
        VAPID_PUBLIC_KEY: 'BA',
        VAPID_PRIVATE_KEY: 'bb',
        FCM_CREDENTIALS_JSON: '{}',
      }),
    );
    expect(() => new ChannelRegistry(config, defaultCatalog(config))).toThrow(); // claves VAPID inválidas
  });
  it('un provider desconocido es un error de configuración claro', () => {
    const config = loadConfig(testEnv({ EMAIL_PROVIDERS: 'nope' }));
    expect(() => new ChannelRegistry(config, defaultCatalog(config))).toThrow(
      /Provider email desconocido: "nope"/,
    );
  });
});
