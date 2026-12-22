import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API_KEY, OTHER_API_KEY } from '../support/env.js';
import { CSRF, TEST_ORIGIN, cookie, createTestApp, session, type TestApp } from '../support/app.js';

const P = '/api/content/v1';
const SIDS = {
  admin: 'sid-admin-aaaaaaaaaaaa',
  reader: 'sid-reader-aaaaaaaaaaa',
  none: 'sid-none-aaaaaaaaaaaaa',
};
const WRITE = [
  'content:rules.read',
  'content:rules.write',
  'content:events.read',
  'content:events.write',
];

let ctx: TestApp | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
});

async function boot(env: Record<string, string> = {}) {
  ctx = await createTestApp({
    extraEnv: env,
    sessions: [
      session(SIDS.admin, 'admin-1', WRITE),
      session(SIDS.reader, 'reader-1', ['content:rules.read']),
      session(SIDS.none, 'none-1', []),
    ],
  });
  await ctx.repo.touchUser('ana', ['crm:deals.write'], 'Ana Pérez');
  await ctx.repo.touchUser('beto', ['crm:deals.read']);
  return ctx;
}

const as = (t: TestApp, sid: string) => {
  const http = () => request(t.app.getHttpServer());
  const unsafe = (r: request.Test) =>
    r.set('Cookie', cookie(sid)).set('X-CSRF-Token', CSRF).set('Origin', TEST_ORIGIN);
  return {
    get: (url: string) => http().get(`${P}${url}`).set('Cookie', cookie(sid)),
    post: (url: string) => unsafe(http().post(`${P}${url}`)),
    patch: (url: string) => unsafe(http().patch(`${P}${url}`)),
    del: (url: string) => unsafe(http().delete(`${P}${url}`)),
  };
};
const m2m = (t: TestApp, method: 'post' | 'put', url: string, key = API_KEY) =>
  request(t.app.getHttpServer())[method](`${P}${url}`).set('X-Api-Key', key);

const DEFINITIONS = {
  events: [
    {
      key: 'crm.deal.assigned',
      name: 'Deal asignado',
      defaultChannels: ['inbox'],
      resourceType: 'deal',
      contextSchema: [
        { path: 'assignee.id', type: 'id', label: 'Asignado', sample: 'ana' },
        { path: 'deal.name', type: 'string', label: 'Nombre', sample: 'Acme' },
      ],
    },
  ],
};
const RULE = {
  eventKey: 'crm.deal.assigned',
  name: 'Avisar al asignado',
  recipients: [{ type: 'context', path: 'assignee.id' }],
  content: { subject: 'Deal {{deal.name}}', text: 'Te asignaron {{deal.name}}' },
  action: { label: 'Ver deal', urlTemplate: '/crm/deals/{{resource.id}}' },
};

async function declared(t: TestApp) {
  const res = await m2m(t, 'put', '/internal/events/definitions').send(DEFINITIONS);
  expect(res.status).toBe(200);
}

describe('M2M: definitions y emit', () => {
  it('declara eventos, 403 con prefijo ajeno y 401 sin clave', async () => {
    const t = await boot();
    const ok = await m2m(t, 'put', '/internal/events/definitions').send(DEFINITIONS);
    expect(ok.body).toEqual({
      source: 'crm',
      results: [{ key: 'crm.deal.assigned', status: 'created' }],
    });
    const again = await m2m(t, 'put', '/internal/events/definitions').send(DEFINITIONS);
    expect(again.body.results[0].status).toBe('unchanged');
    const foreign = await m2m(t, 'put', '/internal/events/definitions').send({
      events: [{ ...DEFINITIONS.events[0], key: 'billing.x' }],
    });
    expect(foreign.status).toBe(403);
    expect(
      (
        await request(t.app.getHttpServer())
          .put(`${P}/internal/events/definitions`)
          .send(DEFINITIONS)
      ).status,
    ).toBe(401);
    expect((await m2m(t, 'put', '/internal/events/definitions').send({ events: [] })).status).toBe(
      400,
    );
  });

  it('emit: 202 con resumen, idempotente, y la notificación llega al asignado', async () => {
    const t = await boot();
    await declared(t);
    await as(t, SIDS.admin).post('/admin/rules').send(RULE).expect(201);
    const body = {
      eventKey: 'crm.deal.assigned',
      actor: { id: 'boss', display: 'La Jefa' },
      resource: { type: 'deal', id: '77' },
      context: { assignee: { id: 'ana' }, deal: { name: 'Acme' } },
    };
    const first = await m2m(t, 'post', '/internal/events/emit')
      .set('Idempotency-Key', 'emit-key-0001')
      .send(body);
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({
      status: 'PROCESSED',
      rulesMatched: 1,
      recipients: 1,
      deliveries: { inbox: { sent: 1, skipped: 0, failed: 0 } },
      replayed: false,
    });
    const replay = await m2m(t, 'post', '/internal/events/emit')
      .set('Idempotency-Key', 'emit-key-0001')
      .send(body);
    expect(replay.status).toBe(202);
    expect(replay.body).toMatchObject({ emissionId: first.body.emissionId, replayed: true });
    expect(t.repo.notifications).toHaveLength(1);
    expect(t.repo.notifications[0]).toMatchObject({
      userId: 'ana',
      title: 'Deal Acme',
      actionUrl: '/crm/deals/77',
    });
  });

  it('emit: 400 sin Idempotency-Key o con destinatarios del productor, 404, 403 de otro source', async () => {
    const t = await boot();
    await declared(t);
    const base = { eventKey: 'crm.deal.assigned', context: {} };
    expect((await m2m(t, 'post', '/internal/events/emit').send(base)).status).toBe(400);
    const keyed = () =>
      m2m(t, 'post', '/internal/events/emit').set('Idempotency-Key', 'emit-key-0002');
    expect((await keyed().send({ ...base, userIds: ['ana'] })).status).toBe(400);
    expect((await keyed().send({ ...base, eventKey: 'crm.nope' })).status).toBe(404);
    const other = await m2m(t, 'post', '/internal/events/emit', OTHER_API_KEY)
      .set('Idempotency-Key', 'emit-key-0003')
      .send(base);
    expect(other.status).toBe(403);
    const none = await keyed().send(base);
    expect(none.body).toMatchObject({ status: 'NO_RULES' });
  });

  it('emit: 503 con el motor apagado', async () => {
    const t = await boot({ RULES_ENGINE_ENABLED: 'false' });
    const res = await m2m(t, 'post', '/internal/events/emit')
      .set('Idempotency-Key', 'emit-key-0004')
      .send({ eventKey: 'crm.deal.assigned', context: {} });
    expect(res.status).toBe(503);
  });
});

describe('admin: reglas', () => {
  it('exige sesión y permisos (read/write)', async () => {
    const t = await boot();
    expect((await request(t.app.getHttpServer()).get(`${P}/admin/rules`)).status).toBe(401);
    expect((await as(t, SIDS.none).get('/admin/rules')).status).toBe(403);
    expect((await as(t, SIDS.reader).get('/admin/rules')).status).toBe(200);
    expect((await as(t, SIDS.reader).post('/admin/rules').send(RULE)).status).toBe(403);
    expect((await as(t, SIDS.none).get('/admin/emissions')).status).toBe(403);
    expect((await as(t, SIDS.none).get('/admin/known-users')).status).toBe(403);
  });

  it('CRUD, duplicar, alternar y borrar', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    const created = await admin.post('/admin/rules').send(RULE);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      eventName: 'Deal asignado',
      eventSource: 'crm',
      channels: null,
      active: true,
      version: 1,
      createdBy: 'admin-1',
    });
    const id = created.body.id as string;
    expect((await admin.get(`/admin/rules/${id}`)).body.name).toBe('Avisar al asignado');
    expect(
      (await admin.get('/admin/rules?eventKey=crm.deal.assigned&active=true')).body.items,
    ).toHaveLength(1);
    expect((await admin.get('/admin/rules?source=otro')).body.items).toHaveLength(0);

    const patched = await admin
      .patch(`/admin/rules/${id}`)
      .send({ name: 'Nuevo', channels: ['inbox'] });
    expect(patched.body).toMatchObject({ name: 'Nuevo', channels: ['inbox'], version: 2 });
    expect(
      (await admin.patch(`/admin/rules/${id}`).set('If-Match', '1').send({ name: 'x' })).status,
    ).toBe(409);
    expect(
      (await admin.patch(`/admin/rules/${id}`).set('If-Match', '2').send({ version: 3, name: 'x' }))
        .status,
    ).toBe(400);
    expect((await admin.patch(`/admin/rules/${id}`).send({ eventKey: 'otro' })).status).toBe(400);

    const copy = await admin.post(`/admin/rules/${id}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ name: 'Nuevo (copia)', active: false });
    const toggled = await admin.post(`/admin/rules/${copy.body.id}/toggle`).send({});
    expect(toggled.body.active).toBe(true);
    expect(
      (await admin.post(`/admin/rules/${copy.body.id}/toggle`).send({ active: true })).body.active,
    ).toBe(true);

    expect((await admin.del(`/admin/rules/${id}`)).status).toBe(204);
    expect((await admin.get(`/admin/rules/${id}`)).status).toBe(404);
    expect((await admin.get('/admin/rules/no-es-uuid')).status).toBe(400);
  });

  it('422 por evento desconocido, ruta fuera del contextSchema y URL no permitida', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    expect((await admin.post('/admin/rules').send({ ...RULE, eventKey: 'x.y' })).status).toBe(422);
    const path = { ...RULE, recipients: [{ type: 'context', path: 'owner.id' }] };
    expect((await admin.post('/admin/rules').send(path)).status).toBe(422);
    const url = { ...RULE, action: { label: 'Ver', urlTemplate: 'https://evil.example.test/x' } };
    expect((await admin.post('/admin/rules').send(url)).status).toBe(422);
    expect((await admin.post('/admin/rules').send({ ...RULE, recipients: [] })).status).toBe(400);
  });

  it('vista previa (borrador y guardada) sin enviar nada', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    const context = { assignee: { id: 'ana' }, deal: { name: 'Acme' } };
    const out = await admin
      .post('/admin/rules/preview')
      .send({ rule: RULE, context, resource: { type: 'deal', id: '5' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      matched: true,
      recipients: { count: 1, sample: ['ana'], bySpec: [{ type: 'context', count: 1 }] },
      rendered: { inbox: { subject: 'Deal Acme', actionUrl: '/crm/deals/5' } },
      warnings: [],
    });
    expect(out.body.conditionTrace).toMatchObject({ matched: true });
    expect(t.repo.notifications).toHaveLength(0);
    const saved = (await admin.post('/admin/rules').send(RULE)).body.id as string;
    expect(
      (await admin.post('/admin/rules/preview').send({ ruleId: saved, context })).body.matched,
    ).toBe(true);
    expect((await admin.post('/admin/rules/preview').send({ context })).status).toBe(400);
    // el lector puede previsualizar
    expect(
      (await as(t, SIDS.reader).post('/admin/rules/preview').send({ ruleId: saved, context }))
        .status,
    ).toBe(200);
  });

  it('prueba: envía sólo al operador, con [TEST]; el lector no puede', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    const id = (await admin.post('/admin/rules').send(RULE)).body.id as string;
    const out = await admin
      .post(`/admin/rules/${id}/test`)
      .send({ context: { deal: { name: 'Zeta' } } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      status: 'ACCEPTED',
      rendered: { subject: '[TEST] Deal Zeta' },
    });
    expect(t.repo.notifications.map((n) => n.userId)).toEqual(['admin-1']);
    expect((await as(t, SIDS.reader).post(`/admin/rules/${id}/test`).send({})).status).toBe(403);
  });
});

describe('admin: ejecuciones, directorio y eventos', () => {
  it('lista y detalla emisiones con filtros y cursor', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    await admin.post('/admin/rules').send(RULE);
    for (const i of [1, 2, 3]) {
      await m2m(t, 'post', '/internal/events/emit')
        .set('Idempotency-Key', `emit-list-000${i}`)
        .send({
          eventKey: 'crm.deal.assigned',
          resource: { type: 'deal', id: `d${i}` },
          context: { assignee: { id: 'ana' }, deal: { name: 'Acme' }, token: 'secreto' },
        })
        .expect(202);
    }
    const page = await admin.get('/admin/emissions?eventKey=crm.deal.assigned&limit=2');
    expect(page.body.items).toHaveLength(2);
    expect(page.body.nextCursor).toEqual(expect.any(String));
    expect(page.body.items[0]).toMatchObject({
      source: 'crm',
      status: 'PROCESSED',
      resourceType: 'deal',
    });
    const next = await admin.get(
      `/admin/emissions?limit=2&cursor=${page.body.nextCursor as string}`,
    );
    expect(next.body.items).toHaveLength(1);
    expect((await admin.get('/admin/emissions?resourceId=d2')).body.items).toHaveLength(1);
    expect((await admin.get('/admin/emissions?status=FAILED')).body.items).toHaveLength(0);
    expect((await admin.get('/admin/emissions?status=NOPE')).status).toBe(400);
    expect((await admin.get('/admin/emissions?cursor=%21%21')).status).toBe(422);
    const detail = await admin.get(`/admin/emissions/${page.body.items[0].id as string}`);
    expect(detail.body.context).toMatchObject({ token: '[redacted]', deal: { name: 'Acme' } });
    expect(detail.body.evaluation[0]).toMatchObject({
      matched: true,
      ruleName: 'Avisar al asignado',
      recipients: { count: 1 },
      deliveries: { inbox: { sent: 1 } },
    });
    expect((await admin.get(`/admin/emissions/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it('known-users y permissions/known', async () => {
    const t = await boot();
    const reader = as(t, SIDS.reader);
    const all = await reader.get('/admin/known-users');
    expect(all.body.items.map((u: { userId: string }) => u.userId).sort()).toEqual(['ana', 'beto']);
    const found = await reader.get('/admin/known-users?q=p%C3%A9rez');
    expect(found.body.items).toEqual([
      expect.objectContaining({ userId: 'ana', username: 'Ana Pérez', tenantId: null }),
    ]);
    expect((await reader.get('/admin/known-users?q=BET')).body.items).toHaveLength(1);
    expect((await reader.get('/admin/known-users?limit=500')).status).toBe(400);
    expect((await reader.get('/admin/permissions/known')).body).toEqual({
      items: ['crm:deals.read', 'crm:deals.write'],
    });
  });

  it('GET /admin/events incluye source, contextSchema, resourceType y conteo de reglas', async () => {
    const t = await boot();
    await declared(t);
    const admin = as(t, SIDS.admin);
    await admin.post('/admin/rules').send(RULE);
    await admin.post('/admin/rules').send({ ...RULE, name: 'off', active: false });
    const events = (await admin.get('/admin/events')).body as Record<string, unknown>[];
    const event = events.find((e) => e['key'] === 'crm.deal.assigned');
    expect(event).toMatchObject({
      source: 'crm',
      resourceType: 'deal',
      rules: { total: 2, active: 1 },
      contextSchema: [{ path: 'assignee.id', type: 'id' }, { path: 'deal.name' }],
    });
    const edit = await admin.patch('/admin/events/x').send({});
    expect(edit.status).toBe(404);
  });
});

describe('compatibilidad de notify-user/event', () => {
  it('sigue funcionando con la misma forma', async () => {
    const t = await boot();
    await t.messaging.createEvent({
      key: 'legacy.event',
      name: 'Legacy',
      description: '',
      category: 'x',
      severity: 'info',
      mandatory: false,
      defaultChannels: ['inbox'],
      templates: {},
      active: true,
      createdBy: 'test',
    });
    await t.repo.createTemplate({
      key: 'legacy-event',
      channel: 'inbox',
      locale: 'es',
      subject: 'S',
      bodyText: 'B',
    });
    const res = await m2m(t, 'post', '/internal/notify-user/event')
      .set('Idempotency-Key', 'legacy-key-001')
      .send({ eventKey: 'legacy.event', userId: 'ana' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      eventKey: 'legacy.event',
      userId: 'ana',
      channels: [{ channel: 'inbox', status: 'sent' }],
    });
  });
});

describe('reglas por defecto de crm', () => {
  const declare = (t: TestApp, keys: string[]) =>
    m2m(t, 'put', '/internal/events/definitions').send({
      events: keys.map((key) => ({ key, name: key, defaultChannels: ['inbox'] })),
    });

  it('se siembran al declarar los eventos, sin duplicar al re-declarar ni pisar ediciones', async () => {
    const t = await boot({ SEED_DEFAULT_RULES: 'true' });
    const admin = as(t, SIDS.admin);
    expect((await admin.get('/admin/rules')).body.items).toHaveLength(0);
    await declare(t, ['crm.deal.assigned', 'crm.activity.overdue']).expect(200);
    await declare(t, ['crm.deal.assigned', 'crm.activity.overdue']).expect(200);
    const items = (await admin.get('/admin/rules')).body.items as Record<string, unknown>[];
    expect(items.map((r) => r['eventKey']).sort()).toEqual([
      'crm.activity.overdue',
      'crm.deal.assigned',
    ]);
    const overdue = items.find((r) => r['eventKey'] === 'crm.activity.overdue');
    expect(overdue).toMatchObject({
      severity: 'warning',
      category: 'crm',
      eventSource: 'crm',
      content: { subject: 'Actividad vencida', text: '{{activity.subject}}' },
      action: { label: 'Ver actividades', urlTemplate: '/crm/activities?overdue=true' },
    });

    await admin
      .patch(`/admin/rules/${overdue?.['id'] as string}`)
      .send({ content: { text: 'mío' } })
      .expect(200);
    await declare(t, ['crm.activity.overdue']).expect(200);
    const after = (await admin.get(`/admin/rules/${overdue?.['id'] as string}`)).body;
    expect(after).toMatchObject({ content: { text: 'mío' }, version: 2 });

    const emit = await m2m(t, 'post', '/internal/events/emit')
      .set('Idempotency-Key', 'seed-emit-0001')
      .send({
        eventKey: 'crm.deal.assigned',
        resource: { type: 'deal', id: '5' },
        context: { assignee: { id: 'ana' }, deal: { name: 'Acme' } },
      });
    expect(emit.body).toMatchObject({ status: 'PROCESSED', recipients: 1 });
    expect(t.repo.notifications[0]).toMatchObject({
      userId: 'ana',
      title: 'Se te asignó un deal',
      body: 'Acme',
      actionUrl: '/crm/deals/5',
    });
  });

  it('borrar una regla sembrada se respeta y POST /admin/rules/defaults/restore la restaura una vez', async () => {
    const t = await boot({ SEED_DEFAULT_RULES: 'true' });
    const admin = as(t, SIDS.admin);
    await declare(t, ['crm.deal.assigned']).expect(200);
    const id = (await admin.get('/admin/rules')).body.items[0].id as string;
    await admin.del(`/admin/rules/${id}`).expect(204);
    await declare(t, ['crm.deal.assigned']).expect(200);
    expect((await admin.get('/admin/rules')).body.items).toHaveLength(0);

    expect((await as(t, SIDS.reader).post('/admin/rules/defaults/restore').send({})).status).toBe(
      403,
    );
    expect(
      (await admin.post('/admin/rules/defaults/restore').send({ eventKey: 'x.y' })).status,
    ).toBe(404);
    expect((await admin.post('/admin/rules/defaults/restore').send({ foo: 1 })).status).toBe(400);
    const restored = await admin
      .post('/admin/rules/defaults/restore')
      .send({ eventKey: 'crm.deal.assigned' });
    expect(restored.status).toBe(200);
    expect(restored.body.restored).toEqual([
      expect.objectContaining({
        eventKey: 'crm.deal.assigned',
        seedKey: 'crm.deal.assigned:notify-assignee',
      }),
    ]);
    expect((await admin.post('/admin/rules/defaults/restore').send({})).body.restored).toEqual([]);
    const items = (await admin.get('/admin/rules')).body.items as { createdBy: string }[];
    expect(items).toHaveLength(1);
    expect(items[0]?.createdBy).toBe('admin-1');
  });
});
