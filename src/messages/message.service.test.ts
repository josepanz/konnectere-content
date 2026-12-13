import { describe, expect, it } from 'vitest';
import { buildServices, fakePush } from '../../test/support/services.js';
import { ENC_KEY } from '../../test/support/env.js';
import { sendMessageSchema, type SendMessageRequest } from './message.dto.js';
import { canonicalJson, sha256Hex } from '../common/crypto.js';
import type { CallerContext } from './message.service.js';

const caller: CallerContext = { callerId: 'crm', sourceService: 'crm', requestId: 'req-12345678' };
const parse = (value: unknown): SendMessageRequest => sendMessageSchema.parse(value);
const welcome = (extra: object = {}) =>
  parse({
    channel: 'email',
    to: 'ana@example.test',
    template: 'welcome',
    templateData: { name: 'Ana', url: 'https://app.example.test' },
    ...extra,
  });

async function seeded(extraEnv: Record<string, string> = {}) {
  const s = buildServices(extraEnv);
  await s.templates.seed();
  return s;
}

describe('MessageService: email con plantilla', () => {
  it('renderiza, escapa y envuelve con el layout; registra el ledger', async () => {
    const s = await seeded();
    const { result, created } = await s.messages.send(
      parse({
        channel: 'email',
        to: 'ana@example.test',
        template: 'welcome',
        templateData: { name: '<b>Ana</b>', url: 'https://x.test/?a=1&b=2' },
      }),
      'idem-0001-aaaa',
      { ...caller, userReference: 'user-9' },
    );
    expect(created).toBe(true);
    expect(result).toMatchObject({
      status: 'ACCEPTED',
      provider: 'primary',
      replayed: false,
      channel: 'email',
    });
    const mail = s.emailA.sent[0];
    expect(mail?.subject).toBe('Te damos la bienvenida, <b>Ana</b>');
    expect(mail?.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(mail?.html).toContain('a=1&amp;b=2');
    expect(mail?.html).toContain('<strong style="font-size:18px">Konnectere</strong>');
    expect(mail?.text).toContain('Hola, <b>Ana</b>'); // texto plano sin escape
    const row = s.repo.messages[0];
    expect(row).toMatchObject({
      sourceService: 'crm',
      userReference: 'user-9',
      requestId: 'req-12345678',
      recipient: 'an***@example.test',
      templateKey: 'welcome',
      contentPolicy: 'NONE',
      contentEnc: null,
    });
    expect(row?.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it('usa el locale pedido y cae al por defecto; 422 si no hay plantilla', async () => {
    const s = await seeded();
    await s.messages.send(welcome({ locale: 'en' }), 'idem-0002-aaaa', caller);
    expect(s.emailA.sent[0]?.subject).toBe('Welcome, Ana');
    await s.messages.send(welcome({ locale: 'fr' }), 'idem-0003-aaaa', caller);
    expect(s.emailA.sent[1]?.subject).toBe('Te damos la bienvenida, Ana');
    await expect(
      s.messages.send(welcome({ template: 'no-existe' }), 'idem-0004-aaaa', caller),
    ).rejects.toThrow(/no encontrada/);
    expect(s.repo.messages).toHaveLength(2);
  });
  it('un valor con CR/LF en el asunto es 422 y no deja rastro en el ledger', async () => {
    const s = await seeded();
    const bad = parse({
      channel: 'email',
      to: 'a@example.test',
      template: 'welcome',
      templateData: { name: 'x\r\nBcc: evil@x.test', url: 'u' },
    });
    await expect(s.messages.send(bad, 'idem-0005-aaaa', caller)).rejects.toThrow(/saltos de línea/);
    expect(s.repo.messages).toHaveLength(0);
    expect(s.emailA.sent).toHaveLength(0);
  });
  it('falta de datos de plantilla es 422', async () => {
    const s = await seeded();
    await expect(
      s.messages.send(
        parse({ channel: 'email', to: 'a@example.test', template: 'welcome' }),
        'idem-0006-aaaa',
        caller,
      ),
    ).rejects.toThrow(/Faltan valores/);
  });
  it('contenido directo: html sin escapar (responsabilidad del emisor) y sin layout', async () => {
    const s = await seeded();
    await s.messages.send(
      parse({ channel: 'email', to: 'a@example.test', subject: 'Hola', body: '<p>x</p>' }),
      'idem-0007-aaaa',
      caller,
    );
    expect(s.emailA.sent[0]).toMatchObject({ subject: 'Hola', html: '<p>x</p>', text: '<p>x</p>' });
  });
});

describe('MessageService: idempotencia', () => {
  it('mismo contenido => mismo resultado sin reenviar', async () => {
    const s = await seeded();
    const first = await s.messages.send(welcome(), 'idem-1000-aaaa', caller);
    const second = await s.messages.send(welcome(), 'idem-1000-aaaa', caller);
    expect(second.created).toBe(false);
    expect(second.result).toEqual({ ...first.result, replayed: true });
    expect(s.emailA.sent).toHaveLength(1);
    expect(s.repo.messages).toHaveLength(1);
  });
  it('el orden de las claves no cambia el hash', async () => {
    const s = await seeded();
    const a = parse({
      channel: 'email',
      to: 'a@example.test',
      template: 'welcome',
      templateData: { name: 'A', url: 'u' },
    });
    const b = parse({
      templateData: { url: 'u', name: 'A' },
      template: 'welcome',
      to: 'a@example.test',
      channel: 'email',
    });
    await s.messages.send(a, 'idem-1001-aaaa', caller);
    await expect(s.messages.send(b, 'idem-1001-aaaa', caller)).resolves.toMatchObject({
      created: false,
    });
  });
  it('contenido distinto con la misma clave => 409', async () => {
    const s = await seeded();
    await s.messages.send(welcome(), 'idem-1002-aaaa', caller);
    await expect(
      s.messages.send(welcome({ to: 'otra@example.test' }), 'idem-1002-aaaa', caller),
    ).rejects.toThrow(/contenido distinto/);
  });
  it('la clave es por llamador: otro servicio puede reutilizarla', async () => {
    const s = await seeded();
    await s.messages.send(welcome(), 'idem-1003-aaaa', caller);
    const other = await s.messages.send(welcome({ to: 'x@example.test' }), 'idem-1003-aaaa', {
      ...caller,
      callerId: 'admin',
      sourceService: 'admin',
    });
    expect(other.created).toBe(true);
    expect(s.repo.messages).toHaveLength(2);
  });
  it('estados: UNAVAILABLE se reintenta con la misma clave; ACCEPTED y REJECTED quedan firmes', async () => {
    const s = await seeded();
    s.emailA.result = { outcome: 'unavailable', reason: 'smtp caído' };
    s.emailB.result = { outcome: 'unavailable', reason: 'backup caído' };
    const first = await s.messages.send(welcome(), 'idem-1004-aaaa', caller);
    expect(first.result).toMatchObject({
      status: 'UNAVAILABLE',
      error: 'backup caído',
      provider: 'backup',
    });
    s.emailA.result = { outcome: 'accepted' };
    const retry = await s.messages.send(welcome(), 'idem-1004-aaaa', caller);
    expect(retry.result).toMatchObject({ status: 'ACCEPTED', provider: 'primary', replayed: true });
    expect(retry.result.id).toBe(first.result.id);
    expect(s.repo.messages).toHaveLength(1);
    await s.messages.send(welcome(), 'idem-1004-aaaa', caller);
    expect(s.emailA.sent).toHaveLength(2); // no vuelve a enviar tras ACCEPTED

    s.emailA.result = { outcome: 'rejected', reason: 'buzón inexistente' };
    const rejected = await s.messages.send(
      welcome({ to: 'r@example.test' }),
      'idem-1005-aaaa',
      caller,
    );
    expect(rejected.result).toMatchObject({ status: 'REJECTED', error: 'buzón inexistente' });
    const again = await s.messages.send(
      welcome({ to: 'r@example.test' }),
      'idem-1005-aaaa',
      caller,
    );
    expect(again.result.status).toBe('REJECTED');
    expect(s.emailA.sent).toHaveLength(3);
  });
  it('una carrera en el insert se resuelve devolviendo el existente', async () => {
    const s = await seeded();
    const original = s.repo.findMessageByKey.bind(s.repo);
    let calls = 0;
    s.repo.findMessageByKey = async (...args) => (calls++ === 0 ? null : original(...args));
    await s.messages.send(welcome(), 'idem-1006-aaaa', caller);
    const raced = await s.messages.send(welcome(), 'idem-1006-aaaa', caller);
    expect(raced.created).toBe(false);
    expect(s.repo.messages).toHaveLength(1);
  });
});

describe('MessageService: providers con fallback', () => {
  it('usa el segundo si el primero no está disponible', async () => {
    const s = await seeded();
    s.emailA.result = { outcome: 'unavailable', reason: 'caído' };
    const { result } = await s.messages.send(welcome(), 'idem-2000-aaaa', caller);
    expect(result).toMatchObject({ status: 'ACCEPTED', provider: 'backup' });
    expect(s.emailA.sent).toHaveLength(1);
    expect(s.emailB.sent).toHaveLength(1);
  });
  it('un rechazo definitivo no prueba el siguiente', async () => {
    const s = await seeded();
    s.emailA.result = { outcome: 'rejected', reason: 'inválido' };
    await s.messages.send(welcome(), 'idem-2001-aaaa', caller);
    expect(s.emailB.sent).toHaveLength(0);
  });
  it('PENDING viejo (caída entre INSERT y UPDATE) se reintenta en el replay; uno reciente no', async () => {
    const s = await seeded({ MESSAGE_PENDING_RETRY_SECONDS: '60' });
    const req = welcome();
    const orphan = async (key: string, ageMs: number) => {
      const { record } = await s.repo.createMessage({
        channel: 'email',
        callerId: caller.callerId,
        idempotencyKey: key,
        sourceService: 'crm',
        userReference: null,
        requestId: null,
        recipient: 'a***@example.test',
        templateKey: 'welcome',
        contentHash: sha256Hex(canonicalJson(req)),
        contentPolicy: 'NONE',
      });
      record.updatedAt = new Date(Date.now() - ageMs);
      return record;
    };
    const fresh = await orphan('idem-pend-0001', 5_000);
    const fresco = await s.messages.send(req, 'idem-pend-0001', caller);
    expect(fresco.result).toMatchObject({ status: 'PENDING', id: fresh.id });
    expect(s.emailA.sent).toHaveLength(0);

    const old = await orphan('idem-pend-0002', 120_000);
    const retried = await s.messages.send(req, 'idem-pend-0002', caller);
    expect(retried.result).toMatchObject({ status: 'ACCEPTED', id: old.id, replayed: true });
    expect(s.emailA.sent).toHaveLength(1);
  });
  it('simulated: true cuando lo atendió el proveedor log', async () => {
    const s = await seeded();
    const logged = await s.messages.send(welcome(), 'idem-log0-aaaa', caller);
    expect(logged.result.simulated).toBe(false); // el fake se llama "primary"
    s.repo.messages[0]!.provider = 'log';
    const again = await s.messages.send(welcome(), 'idem-log0-aaaa', caller);
    expect(again.result.simulated).toBe(true);
  });
  it('sms directo y sin providers configurados => UNAVAILABLE', async () => {
    const s = await seeded();
    const ok = await s.messages.send(
      parse({ channel: 'sms', to: '+595981123456', text: 'Tu código es 123' }),
      'idem-2002-aaaa',
      caller,
    );
    expect(ok.result).toMatchObject({ status: 'ACCEPTED', provider: 'sms' });
    expect(s.sms.sent[0]).toEqual({ to: '+595981123456', text: 'Tu código es 123' });
    const none = buildServices({ SMS_PROVIDERS: '' });
    const res = await none.messages.send(
      parse({ channel: 'sms', to: '+595981123456', text: 'x' }),
      'idem-2003-aaaa',
      caller,
    );
    expect(res.result).toMatchObject({ status: 'UNAVAILABLE', error: 'no_provider_configured' });
  });
  it('una excepción inesperada deja el mensaje UNAVAILABLE (no se pierde el registro)', async () => {
    const s = await seeded();
    s.repo.listPushSubscriptions = () => Promise.reject(new Error('db caída'));
    const res = await s.messages.send(
      parse({ channel: 'push', userIds: ['u1'], subject: 'T', text: 'B' }),
      'idem-2004-aaaa',
      caller,
    );
    expect(res.result).toMatchObject({ status: 'UNAVAILABLE', error: 'db caída' });
  });
});

describe('MessageService: contentPolicy AUDIT', () => {
  it('guarda el contenido cifrado con keyId y TTL; NONE no guarda nada', async () => {
    const s = await seeded();
    await s.messages.send(welcome({ contentPolicy: 'AUDIT' }), 'idem-3000-aaaa', caller);
    const row = s.repo.messages[0];
    expect(row?.contentKeyId).toBe('k1');
    expect(row?.contentEnc).toBeTruthy();
    // Plaintext completo y largo: un fragmento corto (p. ej. "Ana") puede aparecer por azar en el base64 aleatorio.
    expect(row?.contentEnc).not.toContain('Te damos la bienvenida, Ana');
    expect(row?.contentEnc).not.toContain('ana@example.test');
    const days = ((row?.contentExpiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    await s.messages.send(welcome({ to: 'n@example.test' }), 'idem-3001-aaaa', caller);
    expect(s.repo.messages[1]?.contentEnc).toBeNull();
  });
  it('el detalle sólo descifra con permiso', async () => {
    const s = await seeded();
    const { result } = await s.messages.send(
      welcome({ contentPolicy: 'AUDIT' }),
      'idem-3002-aaaa',
      caller,
    );
    const withContent = await s.messages.detail(result.id, true);
    expect(withContent).toMatchObject({
      hasContent: true,
      content: { to: 'ana@example.test', subject: 'Te damos la bienvenida, Ana' },
    });
    const without = await s.messages.detail(result.id, false);
    expect(without).not.toHaveProperty('content');
    expect(JSON.stringify(without)).not.toContain('ana@example.test');
    await expect(s.messages.detail('00000000-0000-0000-0000-000000000000', true)).rejects.toThrow(
      /no encontrado/,
    );
  });
  it('sin claves de cifrado => 422', async () => {
    const s = await seeded({ CONTENT_ENCRYPTION_KEYS: '' });
    await expect(
      s.messages.send(welcome({ contentPolicy: 'AUDIT' }), 'idem-3003-aaaa', caller),
    ).rejects.toThrow(/AUDIT/);
    const ok = buildServices({ CONTENT_ENCRYPTION_KEYS: `k9:${ENC_KEY}` });
    expect(ok.cfg.encryption.keys[0]?.keyId).toBe('k9');
  });
});

describe('MessageService: inbox y push', () => {
  it('inbox por userIds crea una notificación por usuario y emite eventos', async () => {
    const s = await seeded();
    const seen: string[] = [];
    await s.pubsub.subscribe((e) => seen.push(`${e.userId}:${e.event}`));
    const { result } = await s.messages.send(
      parse({
        channel: 'inbox',
        userIds: ['u1', 'u2', 'u1'],
        subject: 'Hola',
        text: 'Mundo',
        category: 'ventas',
        severity: 'success',
        link: '/crm',
        data: { id: 7 },
      }),
      'idem-4000-aaaa',
      caller,
    );
    expect(result).toMatchObject({ status: 'ACCEPTED', provider: 'inbox' });
    expect(s.repo.notifications.map((n) => n.userId)).toEqual(['u1', 'u2']);
    expect(s.repo.notifications[0]).toMatchObject({
      title: 'Hola',
      body: 'Mundo',
      category: 'ventas',
      severity: 'success',
      link: '/crm',
      data: { id: 7 },
      messageId: result.id,
    });
    expect(seen).toEqual([
      'u1:notification.created',
      'u1:unread-count',
      'u2:notification.created',
      'u2:unread-count',
    ]);
    expect(s.repo.messages[0]?.recipient).toBe('users:2');
  });
  it('inbox por permiso usa los usuarios vistos; sin destinatarios => REJECTED', async () => {
    const s = await seeded();
    await s.repo.touchUser('a', ['crm:contacts.read']);
    await s.repo.touchUser('b', ['platform:admin']);
    await s.repo.touchUser('c', ['otro:x.y']);
    const { result } = await s.messages.send(
      parse({ channel: 'inbox', permission: 'crm:contacts.read', subject: 'T', text: 'B' }),
      'idem-4001-aaaa',
      caller,
    );
    expect(result.status).toBe('ACCEPTED');
    expect(s.repo.notifications.map((n) => n.userId).sort()).toEqual(['a', 'b']);
    const none = await s.messages.send(
      parse({ channel: 'inbox', permission: 'nadie:x.y', subject: 'T', text: 'B' }),
      'idem-4002-aaaa',
      caller,
    );
    // platform:admin (b) siempre cubre el permiso
    expect(none.result.status).toBe('ACCEPTED');
    const empty = buildServices();
    const rejected = await empty.messages.send(
      parse({ channel: 'inbox', permission: 'nadie:x.y', subject: 'T', text: 'B' }),
      'idem-4003-aaaa',
      caller,
    );
    expect(rejected.result).toMatchObject({ status: 'REJECTED', error: 'sin destinatarios' });
  });
  it('inbox con plantilla generic-notice', async () => {
    const s = await seeded();
    await s.messages.send(
      parse({
        channel: 'inbox',
        userIds: ['u1'],
        template: 'generic-notice',
        templateData: { title: 'Aviso', message: 'Cuerpo' },
      }),
      'idem-4004-aaaa',
      caller,
    );
    expect(s.repo.notifications[0]).toMatchObject({ title: 'Aviso', body: 'Cuerpo' });
  });
  it('push: sin suscripciones => REJECTED; con suscripciones => ACCEPTED', async () => {
    const s = await seeded();
    const req = parse({
      channel: 'push',
      userIds: ['u1'],
      subject: 'T',
      text: 'B',
      link: '/x',
      data: { a: 1 },
    });
    expect((await s.messages.send(req, 'idem-5000-aaaa', caller)).result).toMatchObject({
      status: 'REJECTED',
      error: 'sin suscripciones push',
    });
    await s.repo.addPushSubscription({
      userId: 'u1',
      kind: 'webpush',
      target: 'https://push.example.test/1',
      subscription: { endpoint: 'https://push.example.test/1' },
    });
    const ok = await s.messages.send(
      parse({ channel: 'push', userIds: ['u1'], subject: 'T2', text: 'B' }),
      'idem-5001-aaaa',
      caller,
    );
    expect(ok.result).toMatchObject({ status: 'ACCEPTED', provider: 'push' });
    expect(s.push.send).toHaveBeenCalledTimes(1);
  });
  it('push: gone elimina la suscripción; unavailable => UNAVAILABLE; rejected => REJECTED', async () => {
    const cases = [
      ['gone', 'REJECTED', 0],
      ['unavailable', 'UNAVAILABLE', 1],
      ['rejected', 'REJECTED', 1],
    ] as const;
    for (const [outcome, status, remaining] of cases) {
      const fake = fakePush('p', ['webpush'], outcome);
      const s = buildServices({ PUSH_PROVIDERS: 'p' }, { push: { p: () => fake.provider } });
      await s.templates.seed();
      await s.repo.addPushSubscription({
        userId: 'u1',
        kind: 'webpush',
        target: 'https://push.example.test/1',
        subscription: null,
      });
      const res = await s.messages.send(
        parse({ channel: 'push', userIds: ['u1'], subject: 'T', text: 'B' }),
        'idem-5002-aaaa',
        caller,
      );
      expect(res.result.status).toBe(status);
      expect(s.repo.pushSubs).toHaveLength(remaining);
    }
  });
});

describe('MessageService: listado del ledger', () => {
  it('filtra y pagina por cursor', async () => {
    const s = await seeded();
    for (let i = 0; i < 5; i += 1) {
      await s.messages.send(
        welcome({ to: `u${i}@example.test` }),
        `idem-600${i}-aaaa`,
        i === 4 ? { ...caller, sourceService: 'otro' } : caller,
      );
    }
    const page1 = await s.messages.list({ limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = await s.messages.list({ limit: 2, cursor: page1.nextCursor as string });
    const page3 = await s.messages.list({ limit: 2, cursor: page2.nextCursor as string });
    const ids = [...page1.items, ...page2.items, ...page3.items].map((m) => m.id);
    expect(new Set(ids).size).toBe(5);
    expect(page3.nextCursor).toBeNull();
    expect((await s.messages.list({ limit: 10, sourceService: 'otro' })).items).toHaveLength(1);
    expect((await s.messages.list({ limit: 10, channel: 'sms' })).items).toHaveLength(0);
    expect(
      (
        await s.messages.list({
          limit: 10,
          status: 'ACCEPTED',
          from: new Date(0),
          to: new Date(Date.now() + 99_999),
        })
      ).items,
    ).toHaveLength(5);
    await expect(s.messages.list({ limit: 1, cursor: '###' })).rejects.toThrow(/cursor/);
  });
});

describe('sendMessageSchema', () => {
  const bad = (value: unknown) => expect(sendMessageSchema.safeParse(value).success).toBe(false);
  it('valida combinaciones por canal', () => {
    bad({ channel: 'email', to: 'no-es-email', template: 'welcome' });
    bad({ channel: 'email', to: 'a@b.co' });
    bad({ channel: 'email', to: 'a@b.co', subject: 'x' });
    bad({ channel: 'email', to: 'a@b.co', template: 't', subject: 's', body: 'b' });
    bad({ channel: 'email', to: 'a@b.co', subject: 'x\ny', body: 'b' });
    bad({ channel: 'email', userIds: ['a'], to: 'a@b.co', template: 't' });
    bad({ channel: 'sms', to: 'abc', text: 'x' });
    bad({ channel: 'sms', to: '+595981123456' });
    bad({ channel: 'push', subject: 'T', text: 'B' });
    bad({ channel: 'push', userIds: ['a'], permission: 'a:b.c', subject: 'T', text: 'B' });
    bad({ channel: 'inbox', userIds: ['a'], subject: 'T' });
    bad({ channel: 'inbox', userIds: ['a'], template: 't', extra: 1 });
    expect(
      sendMessageSchema.safeParse({ channel: 'inbox', userIds: ['a'], subject: 'T', text: 'B' })
        .success,
    ).toBe(true);
  });
});
