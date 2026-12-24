import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { cookieNames } from '@konnectere/bff-kit';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { MemoryMessagingRepository } from '../support/memory.messaging.js';
import { MemoryContentRepository } from '../support/memory.repository.js';
import { API_KEY, OTHER_API_KEY, testEnv } from '../support/env.js';
import {
  CSRF,
  SID,
  SID_ADMIN,
  SID_VIEWER,
  TEST_ORIGIN,
  cookie,
  createTestApp,
  fakeRedis,
  session,
  type TestApp,
} from '../support/app.js';

const P = '/api/content/v1';
let ctx: TestApp | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
});

async function boot(options: Parameters<typeof createTestApp>[0] = {}) {
  ctx = await createTestApp(options);
  return ctx;
}
const api = (t: TestApp) => request(t.app.getHttpServer());
const send = (t: TestApp, key: string, body: object, headers: Record<string, string> = {}) =>
  api(t)
    .post(`${P}/internal/messages`)
    .set('X-Api-Key', API_KEY)
    .set('Idempotency-Key', key)
    .set(headers)
    .send(body);
const inbox = (userId: string, title = 'Hola') => ({
  channel: 'inbox',
  userIds: [userId],
  subject: title,
  text: 'Cuerpo',
});
const broadcast = (t: TestApp, key: string, body: object) =>
  api(t)
    .post(`${P}/internal/notifications/broadcast`)
    .set('X-Api-Key', API_KEY)
    .set('Idempotency-Key', key)
    .send(body);

describe('salud y documentación', () => {
  it('liveness y readiness (Postgres + Redis)', async () => {
    const t = await boot();
    const live = await api(t).get(`${P}/health`);
    expect(live.status).toBe(200);
    expect(live.headers['x-service-version']).toBe('test');
    const ready = await api(t).get(`${P}/health/ready`);
    expect(ready.status).toBe(200);
    expect(Object.keys(ready.body.details)).toEqual(['postgres', 'redis']);
    t.repo.failPing = true;
    const down = await api(t).get(`${P}/health/ready`);
    expect(down.status).toBe(503);
    expect(down.headers['content-type']).toContain('application/problem+json');
  });
  it('readiness verifica SMTP si HEALTH_SMTP_VERIFY y el provider lo soporta', async () => {
    const t = await boot({
      extraEnv: { HEALTH_SMTP_VERIFY: 'true', EMAIL_PROVIDERS: 'ok,fail' },
      catalog: {
        email: {
          ok: () => ({
            id: 'ok',
            send: () => Promise.resolve({ outcome: 'accepted' }),
            verify: () => Promise.resolve(),
          }),
          fail: () => ({
            id: 'fail',
            send: () => Promise.resolve({ outcome: 'accepted' }),
            verify: () => Promise.reject(new Error('no smtp')),
          }),
        },
        sms: { log: () => ({ id: 'log', send: () => Promise.resolve({ outcome: 'accepted' }) }) },
        push: {
          log: () => ({ id: 'log', supports: () => true, send: () => Promise.resolve({}) }),
        },
      },
    });
    expect((await api(t).get(`${P}/health/ready`)).status).toBe(503);
    await t.app.close();
    ctx = await createTestApp({
      extraEnv: { HEALTH_SMTP_VERIFY: 'true', EMAIL_PROVIDERS: 'ok' },
      catalog: {
        email: {
          ok: () => ({
            id: 'ok',
            send: () => Promise.resolve({ outcome: 'accepted' }),
            verify: () => Promise.resolve(),
          }),
        },
        sms: { log: () => ({ id: 'log', send: () => Promise.resolve({ outcome: 'accepted' }) }) },
        push: { log: () => ({ id: 'log', supports: () => true, send: () => Promise.resolve({}) }) },
      },
    });
    const ok = await api(ctx).get(`${P}/health/ready`);
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.body.details)).toContain('email:ok');
  });
  it('Swagger en /docs si está habilitado y apagado si SWAGGER_ENABLED=false', async () => {
    const t = await boot();
    expect((await api(t).get(`${P}/docs`)).status).toBe(200);
    await t.app.close();
    ctx = await createTestApp({ extraEnv: { SWAGGER_ENABLED: 'false' } });
    expect((await api(ctx).get(`${P}/docs`)).status).toBe(404);
  });
  it('responde X-Request-Id y cabeceras de helmet', async () => {
    const t = await boot();
    const res = await api(t).get(`${P}/health`).set('X-Request-Id', 'trace-abc-12345');
    expect(res.headers['x-request-id']).toBe('trace-abc-12345');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('API interna M2M', () => {
  it('sin API key o con key inválida => 401 problem+json', async () => {
    const t = await boot();
    const none = await api(t)
      .post(`${P}/internal/messages`)
      .set('Idempotency-Key', 'idem-0001-aaaa')
      .send(inbox('u'));
    expect(none.status).toBe(401);
    expect(none.headers['content-type']).toContain('application/problem+json');
    const wrong = await api(t)
      .post(`${P}/internal/messages`)
      .set('X-Api-Key', 'nope')
      .set('Idempotency-Key', 'idem-0001-aaaa')
      .send(inbox('u'));
    expect(wrong.status).toBe(401);
    expect((await api(t).post(`${P}/internal/notifications/broadcast`).send({})).status).toBe(401);
  });
  it('una sesión de usuario NO abre la API interna', async () => {
    const t = await boot();
    const res = await api(t)
      .post(`${P}/internal/messages`)
      .set('Cookie', cookie(SID_ADMIN))
      .set('Idempotency-Key', 'idem-0001-aaaa')
      .send(inbox('u'));
    expect(res.status).toBe(401);
  });
  it('requiere Idempotency-Key y valida el cuerpo (400)', async () => {
    const t = await boot();
    const noKey = await api(t)
      .post(`${P}/internal/messages`)
      .set('X-Api-Key', API_KEY)
      .send(inbox('u'));
    expect(noKey.status).toBe(400);
    expect(noKey.body.detail).toMatch(/Idempotency-Key/);
    expect((await send(t, 'corta', inbox('u'))).status).toBe(400);
    const bad = await send(t, 'idem-0002-aaaa', { channel: 'email', to: 'mal' });
    expect(bad.status).toBe(400);
    expect(bad.body.errors.length).toBeGreaterThan(0);
  });
  it('201 al crear, 200 al repetir, 409 si cambia el contenido; guarda la trazabilidad', async () => {
    const t = await boot();
    const headers = {
      'X-Source-Service': 'crm-bff',
      'X-User-Reference': 'user-42',
      'X-Request-Id': 'trace-xyz-12345',
    };
    const first = await send(t, 'idem-0003-aaaa', inbox('user-1'), headers);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      status: 'ACCEPTED',
      provider: 'inbox',
      replayed: false,
      idempotencyKey: 'idem-0003-aaaa',
    });
    const again = await send(t, 'idem-0003-aaaa', inbox('user-1'), headers);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: first.body.id, replayed: true });
    const conflict = await send(t, 'idem-0003-aaaa', inbox('user-1', 'Otro título'));
    expect(conflict.status).toBe(409);
    expect(t.repo.notifications).toHaveLength(1);
    expect(t.repo.messages[0]).toMatchObject({
      callerId: 'crm',
      sourceService: 'crm-bff',
      userReference: 'user-42',
      requestId: 'trace-xyz-12345',
    });
    const other = await api(t)
      .post(`${P}/internal/messages`)
      .set('X-Api-Key', OTHER_API_KEY)
      .set('Idempotency-Key', 'idem-0003-aaaa')
      .send(inbox('user-1', 'Otro título'));
    expect(other.status).toBe(201);
  });
  it('X-User-Reference y X-Source-Service inválidos', async () => {
    const t = await boot();
    const long = await send(t, 'idem-0004-aaaa', inbox('u'), {
      'X-User-Reference': 'x'.repeat(200),
    });
    expect(long.status).toBe(400);
    await send(t, 'idem-0005-aaaa', inbox('u'), { 'X-Source-Service': 'con espacios!' });
    expect(t.repo.messages[0]?.sourceService).toBe('crm');
  });
  it('email con plantilla llega al provider y plantilla inexistente es 422', async () => {
    const t = await boot();
    await t.repo.createTemplate({
      key: 'hi',
      channel: 'email',
      locale: 'es',
      subject: 'Hola {{n}}',
      bodyHtml: '<p>{{n}}</p>',
      bodyText: 'Hola {{n}}',
    });
    const ok = await send(t, 'idem-0006-aaaa', {
      channel: 'email',
      to: 'a@example.test',
      template: 'hi',
      templateData: { n: 'Ana' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: 'ACCEPTED', provider: 'log' });
    const missing = await send(t, 'idem-0007-aaaa', {
      channel: 'email',
      to: 'a@example.test',
      template: 'nope',
    });
    expect(missing.status).toBe(422);
  });
  it('broadcast por usuarios y por permiso', async () => {
    const t = await boot();
    await t.repo.touchUser('p1', ['crm:contacts.read']);
    const byUsers = await broadcast(t, 'idem-0008-aaaa', {
      title: 'Aviso',
      body: 'Mantenimiento',
      userIds: ['a', 'b'],
    });
    expect(byUsers.status).toBe(201);
    expect(byUsers.body.recipients).toBe(2);
    const byPerm = await broadcast(t, 'idem-0009-aaaa', {
      title: 'Aviso',
      body: 'Mantenimiento',
      permission: 'crm:contacts.read',
      severity: 'warning',
    });
    expect(byPerm.body.status).toBe('ACCEPTED');
    expect(byPerm.body.recipients).toBe(1);
    expect(t.repo.notifications.map((n) => n.userId).sort()).toEqual(['a', 'b', 'p1']);
    expect((await broadcast(t, 'idem-0010-aaaa', { title: 'x', body: 'y' })).status).toBe(400);
    const repeat = await broadcast(t, 'idem-0008-aaaa', {
      title: 'Aviso',
      body: 'Mantenimiento',
      userIds: ['a', 'b'],
    });
    expect(repeat.status).toBe(200);
  });
});

describe('API de usuario final (sesión + CSRF)', () => {
  it('sin cookie o con sesión inexistente => 401', async () => {
    const t = await boot();
    expect((await api(t).get(`${P}/notifications/me`)).status).toBe(401);
    const unknown = await api(t)
      .get(`${P}/notifications/me`)
      .set('Cookie', '__Host-knx_sid=sid-inexistente-aaaaaa');
    expect(unknown.status).toBe(401);
    expect((await api(t).get(`${P}/notifications/me/stream`)).status).toBe(401);
  });
  it('lista, cuenta, marca leída, elimina y marca todas', async () => {
    const t = await boot();
    for (const title of ['uno', 'dos', 'tres']) {
      await send(t, `idem-${title}-aaaa`, inbox('user-1', title));
    }
    await send(t, 'idem-ajena-aaaa', inbox('otro-usuario', 'ajena'));
    const get = (path: string) => api(t).get(`${P}${path}`).set('Cookie', cookie(SID));
    const mutate = (method: 'post' | 'delete', path: string) => {
      const req = api(t)[method](`${P}${path}`);
      return req.set('Cookie', cookie(SID)).set('X-CSRF-Token', CSRF).set('Origin', TEST_ORIGIN);
    };

    const list = await get('/notifications/me?limit=2');
    expect(list.status).toBe(200);
    expect(list.body.items.map((n: { title: string }) => n.title)).toEqual(['tres', 'dos']);
    expect(list.body.items[0]).toMatchObject({
      body: 'Cuerpo',
      category: 'general',
      severity: 'info',
      readAt: null,
    });
    expect(typeof list.body.items[0].createdAt).toBe('string');
    expect(t.repo.users.get('user-1')).toEqual([]);
    const next = await get(`/notifications/me?limit=2&cursor=${list.body.nextCursor}`);
    expect(next.body.items.map((n: { title: string }) => n.title)).toEqual(['uno']);
    expect(next.body.nextCursor).toBeNull();
    expect((await get('/notifications/me/unread-count')).body).toEqual({ count: 3 });

    const id = list.body.items[0].id as string;
    const noCsrf = await api(t)
      .post(`${P}/notifications/me/${id}/read`)
      .set('Cookie', `__Host-knx_sid=${SID}`);
    expect(noCsrf.status).toBe(403);
    expect((await mutate('post', `/notifications/me/${id}/read`)).status).toBe(204);
    expect((await get('/notifications/me?unread=true')).body.items).toHaveLength(2);
    expect((await get('/notifications/me/unread-count')).body.count).toBe(2);

    expect((await mutate('delete', `/notifications/me/${id}`)).status).toBe(204);
    expect((await mutate('delete', `/notifications/me/${id}`)).status).toBe(404);
    expect((await mutate('post', '/notifications/me/read-all')).status).toBe(204);
    expect((await get('/notifications/me/unread-count')).body.count).toBe(0);
  });
  it('id inválido es 400; no se toca la notificación de otro usuario (404)', async () => {
    const t = await boot();
    await send(t, 'idem-ajena-aaaa', inbox('otro-usuario', 'ajena'));
    const foreign = t.repo.notifications[0]?.id as string;
    const mutate = (method: 'post' | 'delete', path: string) => {
      const agent = api(t);
      return agent[method](`${P}/notifications/me/${path}`)
        .set('Cookie', cookie(SID))
        .set('X-CSRF-Token', CSRF)
        .set('Origin', TEST_ORIGIN);
    };
    expect((await mutate('post', 'no-es-uuid/read')).status).toBe(400);
    expect((await mutate('post', `${foreign}/read`)).status).toBe(404);
    expect((await mutate('delete', foreign)).status).toBe(404);
    expect(t.repo.notifications).toHaveLength(1);
    const badLimit = await api(t).get(`${P}/notifications/me?limit=0`).set('Cookie', cookie(SID));
    expect(badLimit.status).toBe(400);
    const badCursor = await api(t)
      .get(`${P}/notifications/me?cursor=@@@`)
      .set('Cookie', cookie(SID));
    expect(badCursor.status).toBe(400);
  });
});

describe('push', () => {
  const post = (t: TestApp, body: object) =>
    api(t)
      .post(`${P}/push/subscriptions`)
      .set('Cookie', cookie(SID))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .send(body);
  it('clave VAPID pública (null si no hay)', async () => {
    const t = await boot();
    const none = await api(t).get(`${P}/push/vapid-public-key`).set('Cookie', cookie(SID));
    expect(none.body).toEqual({ key: null });
    await t.app.close();
    ctx = await createTestApp({
      extraEnv: { PUSH_PROVIDERS: 'log', VAPID_PUBLIC_KEY: 'BPublic', VAPID_PRIVATE_KEY: 'priv' },
    });
    const set = await api(ctx).get(`${P}/push/vapid-public-key`).set('Cookie', cookie(SID));
    expect(set.body).toEqual({ key: 'BPublic' });
  });
  it('registra webpush y fcm (201), reemplaza duplicados y elimina (204/404)', async () => {
    const t = await boot();
    const web = await post(t, {
      kind: 'webpush',
      subscription: {
        endpoint: 'https://push.example.test/abc',
        keys: { p256dh: 'k', auth: 'a' },
      },
    });
    expect(web.status).toBe(201);
    expect(web.body).toMatchObject({ kind: 'webpush' });
    expect((await post(t, { kind: 'fcm', token: 'fcm-token-1234567890' })).status).toBe(201);
    await post(t, { kind: 'fcm', token: 'fcm-token-1234567890' });
    expect(t.repo.pushSubs).toHaveLength(2);
    const del = (id: string) =>
      api(t)
        .delete(`${P}/push/subscriptions/${id}`)
        .set('Cookie', cookie(SID))
        .set('X-CSRF-Token', CSRF)
        .set('Origin', TEST_ORIGIN);
    expect((await del(web.body.id)).status).toBe(204);
    expect((await del(web.body.id)).status).toBe(404);
  });
  it('rechaza endpoints inseguros (SSRF) y cuerpos incompletos', async () => {
    const t = await boot();
    const bad = (endpoint: string) => post(t, { kind: 'webpush', subscription: { endpoint } });
    expect((await bad('http://169.254.169.254/latest')).status).toBe(400);
    expect((await bad('https://10.0.0.1/x')).status).toBe(400);
    expect((await post(t, { kind: 'webpush' })).status).toBe(400);
    expect((await post(t, { kind: 'fcm' })).status).toBe(400);
    expect(t.repo.pushSubs).toHaveLength(0);
  });
});

describe('API admin (permisos)', () => {
  const as = (
    t: TestApp,
    ...[method, path, sid, body]: [
      method: 'get' | 'post' | 'put' | 'delete',
      path: string,
      sid: string,
      body?: object,
    ]
  ) => {
    const req = api(t)[method](`${P}${path}`).set('Cookie', cookie(sid));
    if (method !== 'get') req.set('X-CSRF-Token', CSRF).set('Origin', TEST_ORIGIN);
    return body ? req.send(body) : req;
  };
  const tpl = {
    key: 'promo',
    channel: 'email',
    locale: 'es',
    subject: 'Oferta {{who}}',
    bodyHtml: '<p>{{who}}</p>',
    bodyText: 'Oferta {{who}}',
  };
  const note = { title: 'a', body: 'b', userIds: ['x'] };

  it('usuario sin permisos => 403; sin sesión => 401', async () => {
    const t = await boot();
    expect((await as(t, 'get', '/admin/templates', SID)).status).toBe(403);
    expect((await as(t, 'get', '/admin/messages', SID)).status).toBe(403);
    expect((await as(t, 'post', '/admin/notifications/broadcast', SID, note)).status).toBe(403);
    expect((await api(t).get(`${P}/admin/templates`)).status).toBe(401);
  });
  it('permisos granulares: messages.read no alcanza para plantillas ni broadcast', async () => {
    const t = await boot();
    expect((await as(t, 'get', '/admin/messages', SID_VIEWER)).status).toBe(200);
    expect((await as(t, 'get', '/admin/templates', SID_VIEWER)).status).toBe(403);
    expect((await as(t, 'post', '/admin/templates', SID_VIEWER, tpl)).status).toBe(403);
    expect((await as(t, 'post', '/admin/notifications/broadcast', SID_VIEWER, note)).status).toBe(
      403,
    );
  });
  it('mutaciones sin CSRF => 403 aunque haya permiso', async () => {
    const t = await boot();
    const res = await api(t)
      .post(`${P}/admin/templates`)
      .set('Cookie', `__Host-knx_sid=${SID_ADMIN}`)
      .send(tpl);
    expect(res.status).toBe(403);
  });
  it('CRUD de plantillas, versiones y previsualización', async () => {
    const t = await boot();
    const created = await as(t, 'post', '/admin/templates', SID_ADMIN, tpl);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ key: 'promo', version: 1, active: true });
    const v2 = await as(t, 'post', '/admin/templates', SID_ADMIN, {
      ...tpl,
      bodyText: 'v2 {{who}}',
    });
    expect(v2.body.version).toBe(2);
    const filtered = await as(t, 'get', '/admin/templates?key=promo&channel=email', SID_ADMIN);
    expect(filtered.body).toHaveLength(2);
    expect((await as(t, 'get', '/admin/templates?channel=nope', SID_ADMIN)).status).toBe(400);
    expect((await as(t, 'get', `/admin/templates/${v2.body.id}`, SID_ADMIN)).body.bodyText).toBe(
      'v2 {{who}}',
    );
    const put = await as(t, 'put', `/admin/templates/${v2.body.id}`, SID_ADMIN, {
      subject: 'Nuevo {{who}}',
    });
    expect(put.body.subject).toBe('Nuevo {{who}}');

    const preview = await as(t, 'post', '/admin/templates/promo/preview', SID_ADMIN, {
      data: { who: '<Ana>' },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.subject).toBe('Nuevo <Ana>');
    expect(preview.body.html).toContain('&lt;Ana&gt;');
    const noTemplate = await as(t, 'post', '/admin/templates/nope/preview', SID_ADMIN, {
      data: {},
    });
    expect(noTemplate.status).toBe(422);
    const noData = await as(t, 'post', '/admin/templates/promo/preview', SID_ADMIN, { data: {} });
    expect(noData.status).toBe(422);

    // borrador: se renderiza sin persistir y con el mismo escape que el envío real
    const before = (await as(t, 'get', '/admin/templates', SID_ADMIN)).body.length;
    const draft = await as(t, 'post', '/admin/templates/preview', SID_ADMIN, {
      channel: 'email',
      subject: 'Hola {{who}}',
      html: '<p>{{who}}</p>',
      templateData: { who: '<Ana>' },
    });
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({
      subject: 'Hola <Ana>',
      templateKey: '',
      templateVersion: 0,
    });
    expect(draft.body.html).toContain('&lt;Ana&gt;');
    expect(draft.body.html).not.toContain('<Ana>');
    expect((await as(t, 'get', '/admin/templates', SID_ADMIN)).body).toHaveLength(before);
    const breakSubject = await as(t, 'post', '/admin/templates/preview', SID_ADMIN, {
      subject: 'a\r\nBcc: x',
      html: '<p>x</p>',
    });
    expect(breakSubject.status).toBe(422);
    const missingBody = await as(t, 'post', '/admin/templates/preview', SID_ADMIN, {
      subject: 'x',
    });
    expect(missingBody.status).toBe(400);
    expect(
      (await as(t, 'post', '/admin/templates/preview', SID_VIEWER, { subject: 's', html: 'h' }))
        .status,
    ).toBe(403);

    expect(
      (await as(t, 'post', '/admin/templates', SID_ADMIN, { ...tpl, key: 'Mal Key' })).status,
    ).toBe(400);
    expect(
      (await as(t, 'post', '/admin/templates', SID_ADMIN, { ...tpl, subject: null })).status,
    ).toBe(400);
    const id = created.body.id as string;
    expect((await as(t, 'delete', `/admin/templates/${id}`, SID_ADMIN)).status).toBe(204);
    expect((await as(t, 'delete', `/admin/templates/${id}`, SID_ADMIN)).status).toBe(404);
    expect((await as(t, 'get', `/admin/templates/${id}`, SID_ADMIN)).status).toBe(404);
    expect(
      (await as(t, 'put', `/admin/templates/${id}`, SID_ADMIN, { active: false })).status,
    ).toBe(404);
    expect((await as(t, 'get', '/admin/templates/no-uuid', SID_ADMIN)).status).toBe(400);
  });
  it('CRUD de layouts por marca', async () => {
    const t = await boot();
    const body = {
      brandId: 'acme',
      name: 'Acme',
      headerHtml: '<b>{{brandName}}</b>',
      primaryColor: '#112233',
    };
    const created = await as(t, 'post', '/admin/layouts', SID_ADMIN, body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ brandId: 'acme', backgroundColor: '#f4f4f5' });
    expect(created.body.version).toBe(1);
    // reemplazar el layout existente sin versión ya no pisa en silencio: 428
    const noVersion = await as(t, 'post', '/admin/layouts', SID_ADMIN, { ...body, name: 'Acme 2' });
    expect(noVersion.status).toBe(428);
    const stale = await as(t, 'post', '/admin/layouts', SID_ADMIN, {
      ...body,
      name: 'Acme 2',
      version: 9,
    });
    expect(stale.status).toBe(409);
    expect(
      ((await as(t, 'get', '/admin/layouts', SID_ADMIN)).body as { name: string }[]).some(
        (l) => l.name === 'Acme',
      ),
    ).toBe(true);
    const replaced = await api(t)
      .post(`${P}/admin/layouts`)
      .set('Cookie', cookie(SID_ADMIN))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .set('If-Match', '"1"')
      .send({ ...body, name: 'Acme 2' });
    expect(replaced.status).toBe(201);
    expect(replaced.body).toMatchObject({ name: 'Acme 2', version: 2 });
    expect((await as(t, 'get', '/admin/layouts', SID_ADMIN)).body).toHaveLength(2); // default + acme
    const id = created.body.id as string;
    // PUT sin versión: 428 y no modifica nada
    const noVersionPut = await as(t, 'put', `/admin/layouts/${id}`, SID_ADMIN, {
      footerHtml: 'pie',
    });
    expect(noVersionPut.status).toBe(428);
    const put = await as(t, 'put', `/admin/layouts/${id}`, SID_ADMIN, {
      footerHtml: 'pie',
      version: 2,
    });
    expect(put.body).toMatchObject({ footerHtml: 'pie', version: 3 });
    const headerPut = await api(t)
      .put(`${P}/admin/layouts/${id}`)
      .set('Cookie', cookie(SID_ADMIN))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .set('If-Match', '"3"')
      .send({ footerHtml: 'pie 2' });
    expect(headerPut.status).toBe(200);
    expect(headerPut.body.version).toBe(4);
    expect(
      (await as(t, 'put', `/admin/layouts/${id}`, SID_ADMIN, { footerHtml: 'z', version: 1 }))
        .status,
    ).toBe(409);
    const badColor = await as(t, 'post', '/admin/layouts', SID_ADMIN, {
      ...body,
      primaryColor: 'rojo',
    });
    expect(badColor.status).toBe(400);
    expect((await as(t, 'delete', `/admin/layouts/${id}`, SID_ADMIN)).status).toBe(204);
    expect((await as(t, 'delete', `/admin/layouts/${id}`, SID_ADMIN)).status).toBe(404);
    expect(
      (await as(t, 'put', `/admin/layouts/${id}`, SID_ADMIN, { name: 'x', version: 1 })).status,
    ).toBe(404);
  });
  it('ledger: filtros, cursor y contenido descifrado sólo con read-content', async () => {
    const t = await boot();
    const audited = await send(t, 'idem-aud0-aaaa', {
      channel: 'email',
      to: 'ana@example.test',
      subject: 'Secreto',
      body: '<p>hola</p>',
      contentPolicy: 'AUDIT',
    });
    await send(t, 'idem-aud1-aaaa', inbox('user-1'));
    await send(t, 'idem-aud2-aaaa', inbox('user-1', 'otra'), { 'X-Source-Service': 'crm-bff' });
    const page = await as(t, 'get', '/admin/messages?limit=2', SID_VIEWER);
    expect(page.body.items).toHaveLength(2);
    expect(page.body.nextCursor).toBeTruthy();
    expect(JSON.stringify(page.body)).not.toContain('ana@example.test');
    const rest = await as(
      t,
      'get',
      `/admin/messages?limit=2&cursor=${page.body.nextCursor}`,
      SID_VIEWER,
    );
    expect(rest.body.items).toHaveLength(1);
    const email = await as(t, 'get', '/admin/messages?channel=email&status=ACCEPTED', SID_VIEWER);
    expect(email.body.items).toHaveLength(1);
    expect((await as(t, 'get', '/admin/messages?status=XX', SID_VIEWER)).status).toBe(400);

    const mine = await send(t, 'idem-ref0-aaaa', inbox('user-2', 'con ref'), {
      'X-User-Reference': 'ref-42',
    });
    const byRef = await as(t, 'get', '/admin/messages?reference=ref-42', SID_VIEWER);
    expect(byRef.body.items.map((m: { id: string }) => m.id)).toEqual([mine.body.id]);
    expect(byRef.body.items[0].userReference).toBe('ref-42');
    const none = await as(t, 'get', '/admin/messages?reference=nadie', SID_VIEWER);
    expect(none.body.items).toHaveLength(0);

    const viewer = await as(t, 'get', `/admin/messages/${audited.body.id}`, SID_VIEWER);
    expect(viewer.status).toBe(200);
    expect(viewer.body).toMatchObject({ hasContent: true, contentPolicy: 'AUDIT' });
    expect(viewer.body).not.toHaveProperty('content');
    const admin = await as(t, 'get', `/admin/messages/${audited.body.id}`, SID_ADMIN);
    expect(admin.body.content).toMatchObject({
      to: 'ana@example.test',
      subject: 'Secreto',
      html: '<p>hola</p>',
    });
    const unknown = await as(
      t,
      'get',
      '/admin/messages/00000000-0000-4000-8000-000000000000',
      SID_ADMIN,
    );
    expect(unknown.status).toBe(404);
  });
  it('broadcast manual: queda en el ledger con el admin como referencia', async () => {
    const t = await boot();
    const res = await as(t, 'post', '/admin/notifications/broadcast', SID_ADMIN, {
      title: 'Mantenimiento',
      body: 'Esta noche',
      userIds: ['user-1', 'user-2'],
      severity: 'warning',
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('ACCEPTED');
    expect(res.body.recipients).toBe(2);
    expect(t.repo.notifications).toHaveLength(2);
    expect(t.repo.messages[0]).toMatchObject({
      callerId: 'admin:admin-1',
      sourceService: 'admin',
      userReference: 'admin-1',
    });
    expect(
      (await as(t, 'post', '/admin/notifications/broadcast', SID_ADMIN, { title: 'x' })).status,
    ).toBe(400);
  });
  it('broadcast manual idempotente con Idempotency-Key del cliente', async () => {
    const t = await boot();
    const post = (key?: string) => {
      const req = api(t)
        .post(`${P}/admin/notifications/broadcast`)
        .set('Cookie', cookie(SID_ADMIN))
        .set('X-CSRF-Token', CSRF)
        .set('Origin', TEST_ORIGIN);
      if (key) req.set('Idempotency-Key', key);
      return req.send({ title: 'Aviso', body: 'Cuerpo', userIds: ['u1', 'u2'] });
    };
    const first = await post('bcast-key-0001');
    const second = await post('bcast-key-0001');
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.replayed).toBe(true);
    expect(second.body.recipients).toBe(2);
    expect(t.repo.notifications).toHaveLength(2); // no se duplicó
    expect(t.repo.messages).toHaveLength(1);
    await post(); // sin clave: cada envío es nuevo
    expect(t.repo.messages).toHaveLength(2);
    const bad = await api(t)
      .post(`${P}/admin/notifications/broadcast`)
      .set('Cookie', cookie(SID_ADMIN))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .set('Idempotency-Key', 'x')
      .send({ title: 'A', body: 'B', userIds: ['u'] });
    expect(bad.status).toBe(400);
  });
});

interface StreamState {
  buffer: string;
  waiters: { text: string; done: () => void }[];
}

/** Resuelve cuando el buffer del stream contiene `text`; falla por timeout con lo recibido hasta entonces. */
function waitForText(state: StreamState, text: string, ms: number): Promise<void> {
  return new Promise<void>((ok, fail) => {
    if (state.buffer.includes(text)) return ok();
    const timer = setTimeout(
      () => fail(new Error(`timeout esperando "${text}"; recibido: ${state.buffer}`)),
      ms,
    );
    state.waiters.push({
      text,
      done: () => {
        clearTimeout(timer);
        ok();
      },
    });
  });
}

/** Cliente SSE mínimo sobre http (supertest no sirve para streams infinitos). */
function openStream(app: NestExpressApplication, sid: string) {
  const { port } = app.getHttpServer().address() as AddressInfo;
  return new Promise<{
    status: number;
    headers: http.IncomingHttpHeaders;
    read: () => string;
    waitFor: (text: string, ms?: number) => Promise<void>;
    closed: () => boolean;
    close: () => void;
  }>((resolve, reject) => {
    const state: StreamState = { buffer: '', waiters: [] };
    const req = http.get(
      { port, path: `${P}/notifications/me/stream`, headers: { Cookie: cookie(sid) } },
      (res) => {
        let ended = false;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          state.buffer += chunk;
          for (const w of [...state.waiters]) if (state.buffer.includes(w.text)) w.done();
        });
        res.on('end', () => {
          ended = true;
        });
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          read: () => state.buffer,
          closed: () => ended,
          waitFor: (text, ms = 3000) => waitForText(state, text, ms),
          close: () => req.destroy(),
        });
      },
    );
    req.on('error', (e) => {
      if ((e as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(e);
    });
  });
}

describe('SSE', () => {
  it('recibe notification.created, unread-count y notification.read en vivo', async () => {
    const t = await boot();
    await t.app.listen(0);
    const stream = await openStream(t.app, SID);
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    expect(stream.headers['x-accel-buffering']).toBe('no');
    expect(stream.headers['cache-control']).toContain('no-cache');
    await stream.waitFor('event: unread-count\ndata: {"count":0}');

    const created = await send(t, 'idem-sse0-aaaa', {
      ...inbox('user-1', 'En vivo'),
      severity: 'success',
    });
    expect(created.status).toBe(201);
    await stream.waitFor('event: notification.created');
    await stream.waitFor('"title":"En vivo"');
    await stream.waitFor('event: unread-count\ndata: {"count":1}');
    await send(t, 'idem-sse1-aaaa', inbox('otro-usuario', 'ajena'));
    const id = t.repo.notifications.find((n) => n.userId === 'user-1')?.id as string;
    await api(t)
      .post(`${P}/notifications/me/${id}/read`)
      .set('Cookie', cookie(SID))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN);
    await stream.waitFor(`event: notification.read\ndata: {"id":"${id}"}`);
    await stream.waitFor('event: unread-count\ndata: {"count":0}');
    expect(stream.read()).not.toContain('ajena');
    stream.close();
  });
  it('limita conexiones por usuario (429) y libera al cerrar', async () => {
    const t = await boot({ extraEnv: { SSE_MAX_CONNECTIONS_PER_USER: '1' } });
    await t.app.listen(0);
    const first = await openStream(t.app, SID);
    await first.waitFor('unread-count');
    const second = await openStream(t.app, SID);
    expect(second.status).toBe(429);
    first.close();
    await new Promise((r) => setTimeout(r, 150));
    const third = await openStream(t.app, SID);
    expect(third.status).toBe(200);
    third.close();
    second.close();
  });
  it('cierra el stream cuando vence la sesión', async () => {
    const t = await boot({ sessions: [session(SID, 'user-1', [], Date.now() + 400)] });
    await t.app.listen(0);
    const stream = await openStream(t.app, SID);
    await stream.waitFor('unread-count');
    await new Promise((r) => setTimeout(r, 700));
    expect(stream.closed()).toBe(true);
  });
});

describe('estrategia jwt sin Redis', () => {
  it('arranca con SSE local por instancia y rechaza sin cookie', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          env: testEnv({
            SESSION_STRATEGY: 'jwt',
            REDIS_URL: '',
            SESSION_JWT_KEYS: `k:${Buffer.alloc(32, 3).toString('base64url')}`,
          }),
          redis: fakeRedis([]),
          repository: new MemoryContentRepository(),
          messagingRepository: new MemoryMessagingRepository(),
        }),
      ],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app, 'test');
    await app.init();
    const res = await request(app.getHttpServer()).get(`${P}/health/ready`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.details)).toEqual(['postgres']);
    expect((await request(app.getHttpServer()).get(`${P}/notifications/me`)).status).toBe(401);
    await app.close();
  });
});

describe('origen en mutaciones con sesión (CSRF)', () => {
  const readAll = (t: TestApp, sessionCookie = cookie(SID)) =>
    api(t)
      .post(`${P}/notifications/me/read-all`)
      .set('Cookie', sessionCookie)
      .set('X-CSRF-Token', CSRF);

  it('Origin de APP_BASE_URL o same-origin pasan; ajeno, cross-site, same-site y sin cabeceras => 403', async () => {
    const t = await boot();
    await readAll(t).set('Origin', TEST_ORIGIN).expect(204);
    await readAll(t).set('Sec-Fetch-Site', 'same-origin').expect(204);
    const foreign = await readAll(t).set('Origin', 'https://evil.acme.test').expect(403);
    expect(foreign.headers['content-type']).toContain('application/problem+json');
    await readAll(t).set('Sec-Fetch-Site', 'cross-site').expect(403);
    await readAll(t).set('Sec-Fetch-Site', 'same-site').expect(403);
    await readAll(t).expect(403);
  });

  it('M2M (@ServiceToService) sin Origin ni cookie no pasa por la validación de origen', async () => {
    const t = await boot();
    expect((await send(t, 'idem-origin-m2m-aaaa', inbox('user-1'))).status).toBe(201);
  });

  it('ALLOWED_ORIGINS reemplaza al origen de APP_BASE_URL; CSRF_ALLOW_SAME_SITE acepta same-site', async () => {
    const t = await boot({
      extraEnv: { ALLOWED_ORIGINS: 'https://app.acme.test', CSRF_ALLOW_SAME_SITE: 'true' },
    });
    await readAll(t).set('Origin', 'https://app.acme.test').expect(204);
    await readAll(t).set('Origin', TEST_ORIGIN).expect(403);
    await readAll(t).set('Sec-Fetch-Site', 'same-site').expect(204);
  });

  it('COOKIE_PREFIX=acme: lee __Host-acme_sid y __Host-acme_csrf; knx_* y la CSRF sin __Host- no sirven', async () => {
    const t = await boot({ extraEnv: { COOKIE_PREFIX: 'acme' } });
    const names = cookieNames({ prefix: 'acme', secure: true });
    expect(names).toEqual({ session: '__Host-acme_sid', csrf: '__Host-acme_csrf' });
    await api(t).get(`${P}/notifications/me`).set('Cookie', cookie(SID)).expect(401);
    await api(t).get(`${P}/notifications/me`).set('Cookie', cookie(SID, names)).expect(200);
    await readAll(t, cookie(SID, names)).set('Origin', TEST_ORIGIN).expect(204);
    await readAll(t, cookie(SID, { session: '__Host-acme_sid', csrf: 'acme_csrf' }))
      .set('Origin', TEST_ORIGIN)
      .expect(403);
    const docs = await api(t).get(`${P}/docs-json`).expect(200);
    expect(docs.body.components.securitySchemes.session).toMatchObject({
      in: 'cookie',
      name: '__Host-acme_sid',
    });
  });

  it('COOKIE_PREFIX o ALLOWED_ORIGINS inválidos frenan el arranque', async () => {
    await expect(createTestApp({ extraEnv: { COOKIE_PREFIX: 'ACME' } })).rejects.toThrow(
      /COOKIE_PREFIX/,
    );
    await expect(createTestApp({ extraEnv: { ALLOWED_ORIGINS: 'no-es-url' } })).rejects.toThrow(
      /ALLOWED_ORIGINS/,
    );
  });
});
