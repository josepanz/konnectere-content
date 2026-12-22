import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { JobsService } from '../../src/jobs/jobs.service.js';
import { LocalImageStorage } from '../../src/storage/local-storage.js';
import { API_KEY } from '../support/env.js';
import { CSRF, TEST_ORIGIN, cookie, createTestApp, session, type TestApp } from '../support/app.js';

const P = '/api/content/v1';
const ADMIN_PERMS = [
  'content:broadcasts.read',
  'content:broadcasts.write',
  'content:announcements.read',
  'content:announcements.write',
  'content:events.read',
  'content:events.write',
];
const dir = mkdtempSync(join(tmpdir(), 'knx-e2e-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SIDS = {
  admin: 'sid-admin-aaaaaaaaaaaa',
  reader: 'sid-reader-aaaaaaaaaaa',
  ana: 'sid-ana-aaaaaaaaaaaaaa',
  beto: 'sid-beto-aaaaaaaaaaaaa',
  legacy: 'sid-legacy-aaaaaaaaaaa',
};
const ALL = { type: 'ALL' };

let ctx: TestApp | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
});

async function boot(extraEnv: Record<string, string> = {}) {
  ctx = await createTestApp({
    extraEnv: { STORAGE_DRIVER: 'local', STORAGE_LOCAL_SECRET: 'e'.repeat(32), ...extraEnv },
    imageStorage: new LocalImageStorage({ dir, secret: 'e'.repeat(32) }),
    sessions: [
      session(SIDS.admin, 'admin-1', ADMIN_PERMS),
      session(SIDS.reader, 'reader-1', ['content:broadcasts.read']),
      session(SIDS.ana, 'ana', []),
      session(SIDS.beto, 'beto', []),
      session(SIDS.legacy, 'legacy-1', ['content:notifications.send']),
    ],
  });
  for (const u of ['ana', 'beto']) await ctx.repo.touchUser(u, []);
  await ctx.repo.setUserAttributes([
    { userId: 'ana', tenantId: 't1', groupId: 'g1', unitId: 'a' },
    { userId: 'beto', tenantId: 't2', groupId: 'g2', unitId: 'b' },
  ]);
  return ctx;
}

const as = (t: TestApp, sid: string) => {
  const http = () => request(t.app.getHttpServer());
  const unsafe = (r: request.Test) =>
    r.set('Cookie', cookie(sid)).set('X-CSRF-Token', CSRF).set('Origin', TEST_ORIGIN);
  return {
    get: (url: string) => http().get(`${P}${url}`).set('Cookie', cookie(sid)),
    post: (url: string) => unsafe(http().post(`${P}${url}`)),
    put: (url: string) => unsafe(http().put(`${P}${url}`)),
    del: (url: string) => unsafe(http().delete(`${P}${url}`)),
  };
};
const m2m = (t: TestApp, url: string, key: string) =>
  request(t.app.getHttpServer())
    .post(`${P}${url}`)
    .set('X-Api-Key', API_KEY)
    .set('Idempotency-Key', key);

/** Altera el primer carácter de la firma (siempre cambia, a diferencia de fijarlo a un valor). */
const tamper = (url: string) =>
  url.replace(/sig=(.)/, (_m, c: string) => `sig=${c === 'f' ? '0' : 'f'}`);

const inboxTitles = async (t: TestApp, sid: string) =>
  ((await as(t, sid).get('/notifications/me')).body.items as { title: string }[]).map(
    (i) => i.title,
  );

describe('broadcasts administrables: permisos, auditoría y versionado', () => {
  it('permisos: lector sólo lee; sin permiso 403; la autoría sale de la sesión', async () => {
    const t = await boot();
    const body = { title: 'Aviso', body: 'Cuerpo', target: ALL };
    expect((await as(t, SIDS.ana).get('/admin/broadcasts')).status).toBe(403);
    expect((await as(t, SIDS.reader).get('/admin/broadcasts')).status).toBe(200);
    expect((await as(t, SIDS.reader).post('/admin/broadcasts').send(body)).status).toBe(403);
    // La identidad no se puede declarar en el body ni por headers
    const forged = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({ ...body, createdBy: 'otro' });
    expect(forged.status).toBe(400);
    const res = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .set('X-User-Id', 'impostor')
      .set('X-Created-By', 'impostor')
      .send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'SENT',
      createdBy: 'admin-1',
      updatedBy: 'admin-1',
      recipients: 2,
    });
    // el permiso histórico de envío manual también habilita el alta
    const legacy = await as(t, SIDS.legacy)
      .post('/admin/broadcasts')
      .send({ ...body, title: 'Legacy' });
    expect(legacy.body.createdBy).toBe('legacy-1');
  });

  it('If-Match: 428 sin versión, 409 con versión vieja, 200 y updatedBy de quien edita', async () => {
    const t = await boot();
    const publishAt = new Date(Date.now() + 86_400_000).toISOString();
    const created = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({ title: 'A', body: 'B', target: ALL, publishAt });
    const id = created.body.id as string;
    const put = (extra: (r: request.Test) => request.Test, body: object) =>
      extra(as(t, SIDS.admin).put(`/admin/broadcasts/${id}`)).send(body);
    expect((await put((r) => r, { title: 'N' })).status).toBe(428);
    expect((await put((r) => r.set('If-Match', '"7"'), { title: 'N' })).status).toBe(409);
    const ok = await put((r) => r.set('If-Match', '"1"'), { title: 'N' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ title: 'N', version: 2 });
    expect((await put((r) => r, { version: 2, body: 'C' })).status).toBe(200);
    const toggle = (r: request.Test) => r.send({});
    expect(
      (await toggle(as(t, SIDS.admin).post(`/admin/broadcasts/${id}/deactivate`))).status,
    ).toBe(428);
    const off = await toggle(
      as(t, SIDS.admin).post(`/admin/broadcasts/${id}/deactivate`).set('If-Match', '3'),
    );
    expect(off.body).toMatchObject({ active: false, version: 4 });
    expect((await as(t, SIDS.admin).del(`/admin/broadcasts/${id}`)).status).toBe(204);
    expect((await as(t, SIDS.admin).get(`/admin/broadcasts/${id}`)).status).toBe(404);
    expect((await as(t, SIDS.admin).get('/admin/broadcasts?deleted=true')).body.items).toHaveLength(
      1,
    );
  });

  it('desactivar oculta del inbox del usuario; reactivar lo devuelve', async () => {
    const t = await boot();
    const created = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({
        title: 'Visible',
        body: 'B',
        target: { type: 'USER', selectors: [{ user: 'ana' }] },
        actionLabel: 'Ver',
        actionUrl: '/pedidos',
      });
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Visible']);
    const item = (await as(t, SIDS.ana).get('/notifications/me')).body.items[0];
    expect(item).toMatchObject({ actionLabel: 'Ver', actionUrl: '/pedidos' });
    expect(item).not.toHaveProperty('imageKey');
    expect(await inboxTitles(t, SIDS.beto)).toEqual([]);
    const off = await as(t, SIDS.admin)
      .post(`/admin/broadcasts/${created.body.id}/deactivate`)
      .set('If-Match', '1')
      .send({});
    expect(await inboxTitles(t, SIDS.ana)).toEqual([]);
    expect((await as(t, SIDS.ana).get('/notifications/me/unread-count')).body.count).toBe(0);
    await as(t, SIDS.admin)
      .post(`/admin/broadcasts/${created.body.id}/activate`)
      .set('If-Match', String(off.body.version))
      .send({});
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Visible']);
  });

  it('mínimo privilegio: el backoffice no tiene forma de leer notificaciones personales', async () => {
    const t = await boot();
    await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({ title: 'Privado', body: 'B', target: ALL });
    const list = await as(t, SIDS.admin).get('/admin/broadcasts?limit=1');
    expect(JSON.stringify(list.body)).not.toContain('"userId"');
    const one = await as(t, SIDS.admin).get(`/admin/broadcasts/${list.body.items[0].id}`);
    expect(one.body.stats).toEqual({ delivered: 2, read: 0 });
    for (const url of [
      '/admin/notifications',
      '/admin/notifications/ana',
      '/admin/users/ana/notifications',
    ]) {
      expect((await as(t, SIDS.admin).get(url)).status).toBe(404);
    }
    // /notifications/me siempre es del propio usuario: no acepta userId
    expect((await as(t, SIDS.admin).get('/notifications/me?userId=ana')).body.items).toEqual([]);
  });

  it('valida URLs de acción: javascript:, //host y hosts no permitidos', async () => {
    const t = await boot({ ACTION_URL_ALLOWED_HOSTS: 'app.example.test' });
    const create = (extra: object) =>
      as(t, SIDS.admin)
        .post('/admin/broadcasts')
        .send({ title: 'A', body: 'B', target: ALL, ...extra });
    const bad = [
      'javascript:alert(1)',
      '//evil.example.test/x',
      'https://evil.example.test/x',
      'data:text/html,x',
    ];
    for (const actionUrl of bad) {
      expect((await create({ actionLabel: 'Ir', actionUrl })).status).toBe(400);
    }
    expect((await create({ link: 'javascript:alert(1)' })).status).toBe(400);
    expect((await create({ actionLabel: 'Ir' })).status).toBe(400);
    expect(
      (await create({ actionLabel: 'Ir', actionUrl: 'https://app.example.test/x' })).status,
    ).toBe(201);
    // por el camino M2M también
    const direct = await m2m(t, '/internal/messages', 'url-key-0001').send({
      channel: 'inbox',
      userIds: ['ana'],
      subject: 'x',
      text: 'y',
      actionLabel: 'Ir',
      actionUrl: 'javascript:alert(1)',
    });
    expect(direct.status).toBe(400);
  });
});

describe('segmentación jerárquica y CSV', () => {
  it('valida el CSV (reporte de inválidas), lo rechaza fuera de límite y lo usa como destino', async () => {
    const t = await boot({ BROADCAST_CSV_MAX_ROWS: '5' });
    const csv = (type: string, body: string) =>
      as(t, SIDS.admin)
        .post(`/admin/broadcasts/recipients/csv?type=${type}`)
        .set('Content-Type', 'text/csv')
        .send(body);
    const ok = await csv('USER', 'userId,n\nana,1\nbeto,2\nana,3\n,4\nnadie,5');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      total: 5,
      valid: 3,
      duplicates: 1,
      invalidCount: 1,
      type: 'USER',
    });
    expect(ok.body.invalid[0]).toMatchObject({ row: 5, reason: 'falta user' });
    expect((await csv('USER', 'otra\nx')).status).toBe(422);
    expect((await csv('USER', 'userId\na\nb\nc\nd\ne\nf')).status).toBe(413);
    expect((await csv('NADA', 'userId\na')).status).toBe(400);
    const noBody = await as(t, SIDS.admin)
      .post('/admin/broadcasts/recipients/csv?type=USER')
      .send({});
    expect(noBody.status).toBe(422);
    const unit = await csv('UNIT', 'tenant,unit\nt1,a\nt2,b');
    const created = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({
        title: 'Por CSV',
        body: 'B',
        target: { type: 'UNIT', selectors: [unit.body.selectors[0]] },
      });
    expect(created.body.recipients).toBe(1);
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Por CSV']);
    expect(await inboxTitles(t, SIDS.beto)).toEqual([]);
    const reader = await as(t, SIDS.reader)
      .post('/admin/broadcasts/recipients/csv?type=USER')
      .set('Content-Type', 'text/csv')
      .send('userId\na');
    expect(reader.status).toBe(403);
  });

  it('M2M informa atributos jerárquicos y la vista previa cuenta destinatarios', async () => {
    const t = await boot();
    const res = await request(t.app.getHttpServer())
      .put(`${P}/internal/users/attributes`)
      .set('X-Api-Key', API_KEY)
      .send({ users: [{ userId: 'beto', tenantId: 't1', groupId: null }] });
    expect(res.body).toEqual({ updated: 1 });
    const preview = await as(t, SIDS.admin)
      .post('/admin/broadcasts/recipients/preview')
      .send({ target: { type: 'TENANT', selectors: [{ tenant: 't1' }] } });
    expect(preview.body).toEqual({ recipients: 2, resolver: 'claims' });
    expect(
      (await as(t, SIDS.admin).post('/admin/broadcasts/recipients/preview').send({})).status,
    ).toBe(400);
  });
});

describe('publishAt (scheduler)', () => {
  it('queda programado, no se ve, y el job lo publica una sola vez', async () => {
    const t = await boot();
    const at = new Date(Date.now() + 3_600_000);
    const created = await as(t, SIDS.admin)
      .post('/admin/broadcasts')
      .send({ title: 'Diferido', body: 'B', target: ALL, publishAt: at.toISOString() });
    expect(created.body.status).toBe('SCHEDULED');
    expect(await inboxTitles(t, SIDS.ana)).toEqual([]);
    const jobs = t.app.get(JobsService);
    expect(await jobs.runBroadcasts(new Date())).toMatchObject({ dispatched: 0 });
    const run = await jobs.runBroadcasts(new Date(at.getTime() + 1000));
    expect(run).toMatchObject({ ran: true, dispatched: 1 });
    expect(await jobs.runBroadcasts(new Date(at.getTime() + 2000))).toMatchObject({
      dispatched: 0,
    });
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Diferido']);
    const detail = await as(t, SIDS.admin).get(`/admin/broadcasts/${created.body.id}`);
    expect(detail.body).toMatchObject({ status: 'SENT', recipients: 2 });
    // ya enviado: sólo expireAt
    const edit = await as(t, SIDS.admin)
      .put(`/admin/broadcasts/${created.body.id}`)
      .set('If-Match', '1')
      .send({ title: 'No' });
    expect(edit.status).toBe(409);
  });
});

describe('imágenes por URL prefirmada', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const putTo = (t: TestApp, url: string, body: Buffer, type = 'image/png') =>
    request(t.app.getHttpServer()).put(url).set('Content-Type', type).send(body);

  it('sube, adjunta, se sirve por URL firmada de corta duración y se valida todo', async () => {
    const t = await boot();
    const admin = as(t, SIDS.admin);
    const upload = (contentType: string, size: number, sid = SIDS.admin) =>
      as(t, sid).post('/admin/images/upload-url').send({ contentType, size });
    expect((await upload('image/svg+xml', 100)).status).toBe(422);
    expect((await upload('image/png', 99_999_999)).status).toBe(422);
    expect((await upload('image/png', 10, SIDS.reader)).status).toBe(403);
    const ticket = (await upload('image/png', PNG.length)).body;
    expect(ticket).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'image/png' } });
    // aún no subida
    const body = { title: 'Con imagen', body: 'B', target: ALL, imageKey: ticket.key };
    expect((await admin.post('/admin/broadcasts').send(body)).status).toBe(422);
    const rel = (ticket.uploadUrl as string).replace(P, '');
    // firma alterada, tamaño distinto y tipo distinto se rechazan
    expect((await putTo(t, `${P}${tamper(rel)}`, PNG)).status).toBe(403);
    expect((await putTo(t, `${P}${rel}`, Buffer.concat([PNG, PNG]))).status).toBe(422);
    expect((await putTo(t, `${P}${rel}`, PNG, 'image/jpeg')).status).toBe(403);
    expect((await putTo(t, `${P}${rel}`, PNG)).status).toBe(204);
    // claves inventadas o con recorrido
    const fake = [
      'images/../../etc/passwd',
      'otra/cosa.png',
      'images/00000000-0000-4000-8000-000000000000.png',
    ];
    for (const imageKey of fake) {
      const res = await admin.post('/admin/broadcasts').send({ ...body, imageKey });
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect((await admin.post('/admin/broadcasts').send(body)).status).toBe(201);
    const item = (await as(t, SIDS.ana).get('/notifications/me')).body.items[0];
    expect(item.imageUrl).toMatch(/\/storage\/local\/.+\.png\?exp=\d+&sig=/);
    expect(JSON.stringify(item)).not.toContain(ticket.key);
    const img = await request(t.app.getHttpServer()).get(item.imageUrl);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(Buffer.from(img.body).equals(PNG)).toBe(true);
    const tampered = tamper(item.imageUrl);
    expect((await request(t.app.getHttpServer()).get(tampered)).status).toBe(403);
    const expired = item.imageUrl.replace(/exp=\d+/, 'exp=1');
    expect((await request(t.app.getHttpServer()).get(expired)).status).toBe(403);
  });

  it('sin storage configurado las imágenes responden 503', async () => {
    ctx = await createTestApp({ sessions: [session(SIDS.admin, 'admin-1', ADMIN_PERMS)] });
    const res = await as(ctx, SIDS.admin)
      .post('/admin/images/upload-url')
      .send({ contentType: 'image/png', size: 10 });
    expect(res.status).toBe(503);
  });
});

describe('anuncios al login', () => {
  it('lista por prioridad, registra "mostrado", respeta el tope; el estado es por usuario', async () => {
    const t = await boot();
    const create = (extra: object) =>
      as(t, SIDS.admin)
        .post('/admin/announcements')
        .send({ title: 'T', body: 'B', target: ALL, ...extra });
    expect((await as(t, SIDS.ana).get('/admin/announcements')).status).toBe(403);
    expect((await create({ dailyCap: 6 })).status).toBe(400);
    const low = await create({ title: 'Baja', priority: 1, dailyCap: 2 });
    const high = await create({ title: 'Alta', priority: 80 });
    await create({ title: 'Sólo t2', target: { type: 'TENANT', selectors: [{ tenant: 't2' }] } });
    expect(high.body).toMatchObject({ createdBy: 'admin-1', dailyCap: 1 });
    const titles = async (sid: string) =>
      (
        (await as(t, sid).get('/notifications/me/announcements/pending')).body.items as {
          title: string;
        }[]
      ).map((a) => a.title);
    expect(await titles(SIDS.ana)).toEqual(['Alta', 'Baja']);
    const shown = (sid: string, id: string) =>
      as(t, sid).post(`/notifications/me/announcements/${id}/shown`);
    expect((await shown(SIDS.ana, high.body.id)).body).toMatchObject({
      shownToday: 1,
      remaining: 0,
    });
    expect((await shown(SIDS.ana, high.body.id)).body.capped).toBe(true);
    expect(await titles(SIDS.ana)).toEqual(['Baja']);
    expect(await titles(SIDS.beto)).toHaveLength(3);
    expect((await shown(SIDS.ana, low.body.id)).body).toMatchObject({
      shownToday: 1,
      remaining: 1,
    });
    // fuera de su destino: 404
    const all = (await as(t, SIDS.admin).get('/admin/announcements')).body.items as {
      id: string;
      title: string;
    }[];
    const t2 = all.find((a) => a.title === 'Sólo t2');
    expect((await shown(SIDS.ana, t2?.id as string)).status).toBe(404);
    // desactivar / editar con If-Match
    const base = `/admin/announcements/${high.body.id}`;
    expect((await as(t, SIDS.admin).post(`${base}/deactivate`).send({})).status).toBe(428);
    const off = await as(t, SIDS.admin).post(`${base}/deactivate`).set('If-Match', '1').send({});
    expect(off.body.active).toBe(false);
    const stale = await as(t, SIDS.admin).put(base).set('If-Match', '1').send({ priority: 3 });
    expect(stale.status).toBe(409);
    expect((await as(t, SIDS.admin).del(base)).status).toBe(204);
  });
});

describe('eventos de sistema, preferencias y dispositivo nuevo', () => {
  it('catálogo: alta/edición con permisos y versión; los de sistema no se borran', async () => {
    const t = await boot();
    await t.app.init();
    const events = (await as(t, SIDS.admin).get('/admin/events')).body as {
      id: string;
      key: string;
      system: boolean;
    }[];
    expect(events.filter((e) => e.system).map((e) => e.key)).toEqual([
      'security.new-device',
      'security.password-changed',
    ]);
    expect((await as(t, SIDS.ana).get('/admin/events')).status).toBe(403);
    const body = {
      key: 'order.shipped',
      name: 'Pedido enviado',
      defaultChannels: ['inbox'],
      templates: { inbox: 'generic-notice' },
    };
    const created = await as(t, SIDS.admin).post('/admin/events').send(body);
    expect(created.status).toBe(201);
    expect((await as(t, SIDS.admin).post('/admin/events').send(body)).status).toBe(409);
    const url = `/admin/events/${created.body.id}`;
    expect((await as(t, SIDS.admin).put(url).send({ name: 'x' })).status).toBe(428);
    const edit = await as(t, SIDS.admin).put(url).set('If-Match', '1').send({ name: 'Otro' });
    expect(edit.body).toMatchObject({ name: 'Otro', version: 2, updatedBy: 'admin-1' });
    expect((await as(t, SIDS.admin).del(`/admin/events/${events[0]?.id}`)).status).toBe(409);
    expect((await as(t, SIDS.admin).del(url)).status).toBe(204);
  });

  it('preferencias: GET/PUT; un evento obligatorio no se puede desactivar (422)', async () => {
    const t = await boot();
    const prefs = (await as(t, SIDS.ana).get('/notifications/me/preferences')).body.items as {
      eventKey: string;
    }[];
    expect(prefs.map((p) => p.eventKey)).toContain('security.new-device');
    const refuse = await as(t, SIDS.ana)
      .put('/notifications/me/preferences')
      .send({
        preferences: [{ eventKey: 'security.new-device', channel: 'email', enabled: false }],
      });
    expect(refuse.status).toBe(422);
    await as(t, SIDS.admin)
      .post('/admin/events')
      .send({ key: 'promo.news', name: 'Novedades', defaultChannels: ['inbox', 'email'] });
    const ok = await as(t, SIDS.ana)
      .put('/notifications/me/preferences')
      .send({ preferences: [{ eventKey: 'promo.news', channel: 'email', enabled: false }] });
    expect(ok.status).toBe(200);
    const item = ok.body.items.find((i: { eventKey: string }) => i.eventKey === 'promo.news');
    const email = item.channels.find((c: { channel: string }) => c.channel === 'email');
    expect(email.enabled).toBe(false);
    const empty = await as(t, SIDS.ana)
      .put('/notifications/me/preferences')
      .send({ preferences: [] });
    expect(empty.status).toBe(400);
  });

  it('notify-user/event es idempotente, exige API key y respeta preferencias', async () => {
    const t = await boot();
    await as(t, SIDS.admin)
      .post('/admin/events')
      .send({
        key: 'promo.news',
        name: 'Novedades',
        defaultChannels: ['inbox'],
        templates: { inbox: 'generic-notice' },
      });
    const body = {
      eventKey: 'promo.news',
      userId: 'ana',
      templateData: { title: 'Hola', message: 'Mundo' },
    };
    const url = `${P}/internal/notify-user/event`;
    expect((await request(t.app.getHttpServer()).post(url).send(body)).status).toBe(401);
    const noKey = await request(t.app.getHttpServer())
      .post(url)
      .set('X-Api-Key', API_KEY)
      .send(body);
    expect(noKey.status).toBe(400);
    const notify = (key: string, extra: object = {}) =>
      m2m(t, '/internal/notify-user/event', key).send({ ...body, ...extra });
    const first = await notify('evt-e2e-0001');
    expect(first.status).toBe(201);
    expect(first.body.channels[0]).toMatchObject({
      channel: 'inbox',
      status: 'sent',
      replayed: false,
    });
    const again = await notify('evt-e2e-0001');
    expect(again.status).toBe(200);
    expect(again.body.channels[0].replayed).toBe(true);
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Hola']);
    const other = { templateData: { title: 'x', message: 'y' } };
    expect((await notify('evt-e2e-0001', other)).status).toBe(409);
    expect((await notify('evt-e2e-0002', { eventKey: 'no.existe' })).status).toBe(404);
    await as(t, SIDS.ana)
      .put('/notifications/me/preferences')
      .send({ preferences: [{ eventKey: 'promo.news', channel: 'inbox', enabled: false }] });
    const skipped = await notify('evt-e2e-0003');
    expect(skipped.body.channels[0]).toMatchObject({
      status: 'skipped',
      reason: 'preference_disabled',
    });
  });

  it('device-seen: alerta sólo ante una huella nueva (con otras ya conocidas)', async () => {
    const t = await boot();
    const seen = (fingerprint: string) =>
      request(t.app.getHttpServer())
        .post(`${P}/internal/security/device-seen`)
        .set('X-Api-Key', API_KEY)
        .send({
          userId: 'ana',
          fingerprint,
          label: 'Chrome en Windows',
          contact: { email: 'ana@example.test' },
        });
    expect((await seen('huella-primer-equipo-0001')).body).toEqual({
      newDevice: true,
      alerted: false,
    });
    expect((await seen('huella-primer-equipo-0001')).body).toEqual({
      newDevice: false,
      alerted: false,
    });
    expect((await seen('huella-segundo-equipo-002')).body).toEqual({
      newDevice: true,
      alerted: true,
    });
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Nuevo acceso a tu cuenta']);
    const noAuth = await request(t.app.getHttpServer())
      .post(`${P}/internal/security/device-seen`)
      .send({});
    expect(noAuth.status).toBe(401);
    const short = await m2m(t, '/internal/security/device-seen', 'k-0000001').send({
      userId: 'a',
      fingerprint: 'corta',
    });
    expect(short.status).toBe(400);
  });
});

describe('push: suscripciones, logout y tópicos', () => {
  const sub = (endpoint: string, extra: object = {}) => ({
    kind: 'webpush',
    subscription: { endpoint, keys: { p256dh: 'x', auth: 'y' } },
    ...extra,
  });

  it('el mismo endpoint en otro usuario invalida la suscripción previa (replaced)', async () => {
    const t = await boot();
    const endpoint = 'https://push.example.test/compartido';
    const first = await as(t, SIDS.ana).post('/push/subscriptions').send(sub(endpoint));
    expect(first.body.replaced).toBe(0);
    const beto = await as(t, SIDS.beto).post('/push/subscriptions').send(sub(endpoint));
    expect(beto.body.replaced).toBe(1);
    expect(t.repo.pushSubs.map((s) => s.userId)).toEqual(['beto']);
  });

  it('unsubscribe por sesión, dispositivo y todas; idempotente; sólo las propias', async () => {
    const t = await boot();
    const ana = as(t, SIDS.ana);
    const add = (n: number, deviceId?: string) =>
      ana
        .post('/push/subscriptions')
        .send(sub(`https://push.example.test/a${n}`, deviceId ? { deviceId } : {}));
    await add(1, 'device-aaaa-0001');
    await add(2, 'device-aaaa-0002');
    await as(t, SIDS.beto).post('/push/subscriptions').send(sub('https://push.example.test/b1'));
    const unsub = (body: object) => ana.post('/push/subscriptions/unsubscribe').send(body);
    expect((await unsub({ scope: 'device', deviceId: 'device-aaaa-0001' })).body).toEqual({
      removed: 1,
    });
    expect((await unsub({ scope: 'device', deviceId: 'device-aaaa-0001' })).body).toEqual({
      removed: 0,
    });
    expect((await unsub({ scope: 'session' })).body).toEqual({ removed: 1 });
    await add(3);
    expect((await unsub({ scope: 'all' })).body).toEqual({ removed: 1 });
    expect(t.repo.pushSubs.map((s) => s.userId)).toEqual(['beto']);
    expect((await unsub({ scope: 'device' })).status).toBe(400);
    expect((await unsub({ scope: 'otra' })).status).toBe(400);
    // nunca guarda el sid, sólo su hash
    await add(4);
    expect(JSON.stringify(t.repo.pushSubs)).not.toContain(SIDS.ana);
  });

  it('tópicos FCM: 503 sin proveedor; validación del tópico; webhook SMS 404 si no existe', async () => {
    const t = await boot();
    const topic = { topic: 'novedades', title: 'T', body: 'B' };
    expect((await m2m(t, '/internal/push/topics/send', 'topic-e2e-001').send(topic)).status).toBe(
      503,
    );
    const badTopic = { ...topic, topic: 'mal tópico!' };
    expect(
      (await m2m(t, '/internal/push/topics/send', 'topic-e2e-002').send(badTopic)).status,
    ).toBe(400);
    const members = { topic: 'novedades', userIds: ['ana'] };
    expect((await m2m(t, '/internal/push/topics/subscribe', 'k').send(members)).status).toBe(503);
    const hook = () => request(t.app.getHttpServer()).post(`${P}/internal/webhooks/sms-status`);
    const missing = await hook()
      .set('X-Api-Key', API_KEY)
      .send({ providerMessageId: 'inexistente', status: 'delivered' });
    expect(missing.status).toBe(404);
    expect((await hook().send({})).status).toBe(401);
  });
});

describe('compatibilidad', () => {
  it('el broadcast M2M existente sigue funcionando junto a las funciones nuevas', async () => {
    const t = await boot();
    const res = await m2m(t, '/internal/notifications/broadcast', 'legacy-e2e-001').send({
      title: 'Viejo',
      body: 'B',
      userIds: ['ana'],
    });
    expect(res.status).toBe(201);
    expect(await inboxTitles(t, SIDS.ana)).toEqual(['Viejo']);
  });
});
