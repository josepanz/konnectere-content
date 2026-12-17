import { describe, expect, it } from 'vitest';
import { addEvent, addUsers } from '../../test/support/rules.js';
import { buildServices } from '../../test/support/services.js';
import { previewSchema, ruleSchemas } from './rule.dto.js';
import { sampleContext } from './rule.service.js';

const limits = { specsMax: 3, selectorsMax: 10 };
const schemas = ruleSchemas(limits);
const body = (over: Record<string, unknown> = {}) => ({
  eventKey: 'crm.deal.assigned',
  name: 'Mi regla',
  recipients: [{ type: 'context', path: 'assignee.id' }],
  ...over,
});
const { eventKey: _k, ...base } = body();
const SAMPLE = { assignee: { id: 'u1' }, deal: { name: 'Acme' } };

async function setup(env: Record<string, string> = {}) {
  const s = buildServices(env);
  await addUsers(s, [
    { id: 'u1', permissions: ['crm:deals.write'] },
    { id: 'u2', permissions: ['crm:deals.write'] },
    { id: 'op' },
  ]);
  const event = await addEvent(s, {
    contextSchema: [
      { path: 'assignee.id', type: 'id', label: 'Asignado', sample: 'u1' },
      { path: 'watcherIds', type: 'id[]', label: 'Seguidores', sample: ['u2'] },
      { path: 'deal.name', type: 'string', label: 'Nombre', sample: 'Acme' },
    ],
  });
  const create = (over: Record<string, unknown> = {}) =>
    s.rules.create(schemas.create.parse(body(over)), 'op');
  return { s, event, create };
}

describe('esquema de la regla', () => {
  const ok = (over: Record<string, unknown>) => schemas.create.safeParse(body(over)).success;

  it('aplica topes y rechaza formas inválidas', () => {
    expect(ok({})).toBe(true);
    expect(ok({ recipients: [] })).toBe(false);
    const four = Array.from({ length: 4 }, () => ({ type: 'users', userIds: ['a'] }));
    expect(ok({ recipients: four })).toBe(false);
    expect(ok({ recipients: [{ type: 'users', userIds: [] }] })).toBe(false);
    expect(ok({ recipients: [{ type: 'permission', permissions: ['x'] }] })).toBe(false);
    expect(ok({ recipients: [{ type: 'context', path: 'a b' }] })).toBe(false);
    expect(ok({ recipients: [{ type: 'raro' }] })).toBe(false);
    const target = (selectors: unknown[]) => [
      { type: 'target', target: { type: 'TENANT', selectors } },
    ];
    expect(ok({ recipients: target([{ unit: 'u' }]) })).toBe(false);
    expect(ok({ recipients: target([{ tenant: '{{t}}' }]) })).toBe(true);
    expect(ok({ name: '' })).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
    expect(ok({ channels: ['fax'] })).toBe(false);
    expect(ok({ action: { label: 'Ver' } })).toBe(false);
    expect(ok({ action: { urlTemplate: '/x' } })).toBe(false);
    expect(ok({ action: { label: 'Ver', urlTemplate: '/x' } })).toBe(true);
    expect(ok({ content: {} })).toBe(false);
    expect(ok({ content: { subject: 'a\nb' } })).toBe(false);
    expect(ok({ throttle: { windowSeconds: 0, key: 'recipient' } })).toBe(false);
    expect(ok({ throttle: { windowSeconds: 60, key: 'otra' } })).toBe(false);
    expect(ok({ conditions: { all: [] } })).toBe(false);
    expect(ok({ templateOverrides: { inbox: 'Mala Clave' } })).toBe(false);
    expect(ok({ priority: -1 })).toBe(false);
  });

  it('el parche es parcial, no cambia el evento y admite version', () => {
    expect(schemas.patch.safeParse({ name: 'x', version: 2 }).success).toBe(true);
    expect(schemas.patch.safeParse({ eventKey: 'otro.evento' }).success).toBe(false);
    expect(schemas.patch.safeParse({}).success).toBe(true);
  });

  it('la vista previa exige ruleId o rule, no ambos', () => {
    const p = previewSchema(limits);
    expect(p.safeParse({ ruleId: crypto.randomUUID() }).success).toBe(true);
    expect(p.safeParse({ rule: base, eventKey: 'a.b' }).success).toBe(true);
    expect(p.safeParse({}).success).toBe(false);
    expect(p.safeParse({ ruleId: crypto.randomUUID(), rule: base }).success).toBe(false);
  });
});

describe('RuleService: CRUD', () => {
  it('crea con valores por defecto y expone la vista', async () => {
    const { create } = await setup();
    expect(await create()).toMatchObject({
      eventKey: 'crm.deal.assigned',
      eventName: 'Deal asignado',
      eventSource: 'crm',
      active: true,
      priority: 100,
      excludeActor: true,
      excludeUserIds: [],
      channels: null,
      conditions: null,
      content: null,
      throttle: null,
      version: 1,
      createdBy: 'op',
      updatedBy: 'op',
    });
  });

  it('422 si el evento no existe', async () => {
    const { create } = await setup();
    await expect(create({ eventKey: 'nada.nada' })).rejects.toMatchObject({ status: 422 });
  });

  it('422 si una ruta no existe en el contextSchema (sólo con schema)', async () => {
    const { create, s } = await setup();
    await expect(
      create({ recipients: [{ type: 'context', path: 'owner.id' }] }),
    ).rejects.toMatchObject({
      status: 422,
    });
    await expect(
      create({ recipients: [{ type: 'context', path: 'watcherIds[]' }] }),
    ).resolves.toBeTruthy();
    await addEvent(s, { key: 'crm.free', contextSchema: [] });
    const free = schemas.create.parse(
      body({ eventKey: 'crm.free', recipients: [{ type: 'context', path: 'x.y' }] }),
    );
    await expect(s.rules.create(free, 'op')).resolves.toBeTruthy();
  });

  it('valida las URL de la acción contra los hosts permitidos', async () => {
    const { create } = await setup({ ACTION_URL_ALLOWED_HOSTS: 'app.example.test' });
    const action = (urlTemplate: string) => ({ action: { label: 'Ver', urlTemplate } });
    await expect(create(action('/crm/deals/{{resource.id}}'))).resolves.toBeTruthy();
    await expect(
      create(action('https://app.example.test/d/{{resource.id}}')),
    ).resolves.toBeTruthy();
    for (const bad of [
      'https://evil.example.test/x',
      '//evil.test',
      'javascript:alert(1)',
      'crm/x',
    ]) {
      await expect(create(action(bad))).rejects.toMatchObject({ status: 422 });
    }
    await expect(
      create({ action: { label: 'Ver', urlTemplate: '/x', link: 'http://insegura/{{a}}' } }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('respeta RULES_MAX_PER_EVENT', async () => {
    const { create } = await setup({ RULES_MAX_PER_EVENT: '2' });
    await create();
    await create();
    await expect(create()).rejects.toMatchObject({ status: 422 });
  });

  it('edita parcialmente y verifica la versión cuando viene', async () => {
    const { s, create } = await setup();
    const rule = await create();
    const edited = await s.rules.update(
      rule.id,
      { name: 'Nuevo', channels: ['inbox', 'inbox'] },
      undefined,
      'op2',
    );
    expect(edited).toMatchObject({
      name: 'Nuevo',
      channels: ['inbox'],
      version: 2,
      updatedBy: 'op2',
      createdBy: 'op',
    });
    await expect(s.rules.update(rule.id, { name: 'X' }, 1, 'op')).rejects.toMatchObject({
      status: 409,
    });
    expect((await s.rules.update(rule.id, { name: 'Y' }, 2, 'op')).version).toBe(3);
    await expect(s.rules.update('no-existe', { name: 'Y' }, undefined, 'op')).rejects.toMatchObject(
      {
        status: 404,
      },
    );
  });

  it('el parche limpia con null y vuelve a validar el resultado', async () => {
    const { s, create } = await setup();
    const rule = await create({
      description: 'd',
      channels: ['inbox'],
      content: { subject: 's', text: 't' },
      throttle: { windowSeconds: 60, key: 'recipient' },
    });
    const cleared = await s.rules.update(
      rule.id,
      { description: null, channels: null, content: null, throttle: null },
      undefined,
      'op',
    );
    expect(cleared).toMatchObject({
      description: null,
      channels: null,
      content: null,
      throttle: null,
    });
    await expect(
      s.rules.update(rule.id, { recipients: [{ type: 'context', path: 'nada' }] }, undefined, 'op'),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('lista con filtros (evento, activo, source)', async () => {
    const { s, create } = await setup();
    await addEvent(s, { key: 'billing.paid', source: 'billing', contextSchema: [] });
    await create({ name: 'a' });
    const off = await create({ name: 'b', active: false });
    await s.rules.create(schemas.create.parse(body({ eventKey: 'billing.paid', name: 'c' })), 'op');
    expect((await s.rules.list({})).items.map((r) => r.name).sort()).toEqual(['a', 'b', 'c']);
    expect((await s.rules.list({ eventKey: 'billing.paid' })).items.map((r) => r.name)).toEqual([
      'c',
    ]);
    expect((await s.rules.list({ active: false })).items.map((r) => r.id)).toEqual([off.id]);
    expect((await s.rules.list({ source: 'crm' })).items).toHaveLength(2);
  });

  it('duplica inactiva con "(copia)" y respeta el tope', async () => {
    const { s, create } = await setup();
    const rule = await create({ content: { text: 'hola' } });
    const copy = await s.rules.duplicate(rule.id, 'op2');
    expect(copy).toMatchObject({
      name: 'Mi regla (copia)',
      active: false,
      version: 1,
      createdBy: 'op2',
      content: { text: 'hola' },
    });
    expect(copy.id).not.toBe(rule.id);
    await expect(s.rules.duplicate('x', 'op')).rejects.toMatchObject({ status: 404 });
    const tight = await setup({ RULES_MAX_PER_EVENT: '1' });
    const only = await tight.create();
    await expect(tight.s.rules.duplicate(only.id, 'op')).rejects.toMatchObject({ status: 422 });
  });

  it('alterna o fija el estado activo', async () => {
    const { s, create } = await setup();
    const rule = await create();
    expect((await s.rules.toggle(rule.id, undefined, 'op')).active).toBe(false);
    expect((await s.rules.toggle(rule.id, undefined, 'op')).active).toBe(true);
    expect((await s.rules.toggle(rule.id, false, 'op')).active).toBe(false);
    await expect(s.rules.toggle('x', undefined, 'op')).rejects.toMatchObject({ status: 404 });
  });

  it('borra y avisa si no existe', async () => {
    const { s, create } = await setup();
    const rule = await create();
    await s.rules.remove(rule.id);
    await expect(s.rules.get(rule.id)).rejects.toMatchObject({ status: 404 });
    await expect(s.rules.remove(rule.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('RuleService: vista previa y prueba', () => {
  const draft = (over: Record<string, unknown> = {}) => schemas.draft.parse({ ...base, ...over });
  const preview = (
    s: Awaited<ReturnType<typeof setup>>['s'],
    rule: unknown,
    ctx: object = SAMPLE,
  ) =>
    s.rules.preview({
      rule: rule as ReturnType<typeof draft>,
      eventKey: 'crm.deal.assigned',
      context: ctx as Record<string, unknown>,
    });

  it('arma el contexto de ejemplo desde los sample del schema', async () => {
    const { event } = await setup();
    expect(sampleContext(event)).toEqual({
      assignee: { id: 'u1' },
      watcherIds: ['u2'],
      deal: { name: 'Acme' },
    });
  });

  it('previsualiza un borrador: coincidencia, destinatarios por bloque y render', async () => {
    const { s } = await setup();
    const out = await s.rules.preview({
      rule: draft({
        recipients: [
          { type: 'context', path: 'assignee.id' },
          { type: 'permission', permissions: ['crm:deals.write'] },
        ],
        content: { subject: 'Deal {{deal.name}}', text: 'Hola {{actor.display}}' },
        action: { label: 'Ver', urlTemplate: '/d/{{resource.id}}' },
        conditions: { path: 'deal.name', op: 'eq', value: 'Acme' },
      }),
      eventKey: 'crm.deal.assigned',
      context: SAMPLE,
      actor: { id: 'op', display: 'Op' },
      resource: { type: 'deal', id: '9' },
    });
    expect(out.matched).toBe(true);
    expect(out.recipients).toMatchObject({
      count: 2,
      sample: ['u1', 'u2'],
      bySpec: [
        { type: 'context', count: 1 },
        { type: 'permission', count: 2 },
      ],
    });
    expect(out.rendered['inbox']).toMatchObject({
      source: 'inline',
      subject: 'Deal Acme',
      text: 'Hola Op',
      actionLabel: 'Ver',
      actionUrl: '/d/9',
    });
    expect(out.warnings).toEqual([]);
  });

  it('sin contexto usa los ejemplos del schema y avisa de lo que falta', async () => {
    const { s } = await setup();
    const out = await preview(s, draft({ content: { text: 'x {{falta}}' } }), {});
    expect(out.recipients.sample).toEqual(['u1']);
    expect(out.warnings).toContain('inbox:missing:falta');
  });

  it('informa condiciones que no coinciden, pero igual calcula el resto', async () => {
    const { s } = await setup();
    const out = await preview(
      s,
      draft({ conditions: { path: 'deal.name', op: 'eq', value: 'otro' } }),
    );
    expect(out.matched).toBe(false);
    expect(out.conditionTrace).toMatchObject({ kind: 'leaf', matched: false, actual: 'Acme' });
    expect(out.recipients.count).toBe(1);
  });

  it('limita la muestra a 20 y avisa si no se pueden resolver destinatarios', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `x${i}`);
    const rule = draft({ recipients: [{ type: 'users', userIds: ids }] });
    const { s } = await setup({ RECIPIENT_MAX: '30' });
    const out = await preview(s, rule, {});
    expect(out.recipients.count).toBe(25);
    expect(out.recipients.sample).toHaveLength(20);
    const tight = await setup({ RECIPIENT_MAX: '2' });
    const broken = await preview(tight.s, rule, {});
    expect(broken.recipients.count).toBe(0);
    expect(broken.warnings.some((w) => w.startsWith('recipients_error:'))).toBe(true);
  });

  it('previsualiza una regla guardada y valida el evento', async () => {
    const { s, create } = await setup();
    const rule = await create({ content: { text: 'hola' } });
    const out = await s.rules.preview({ ruleId: rule.id, context: {} });
    expect(out.rendered['inbox']).toMatchObject({ text: 'hola' });
    const fail = (input: Parameters<typeof s.rules.preview>[0], status: number) =>
      expect(s.rules.preview(input)).rejects.toMatchObject({ status });
    await fail({ ruleId: rule.id, eventKey: 'otro.k', context: {} }, 422);
    await fail({ ruleId: 'no-existe', context: {} }, 404);
    await fail({ rule: draft(), context: {} }, 422);
    await fail({ rule: draft(), eventKey: 'no.existe', context: {} }, 422);
    await fail(
      {
        rule: draft({ recipients: [{ type: 'context', path: 'zzz' }] }),
        eventKey: 'crm.deal.assigned',
        context: {},
      },
      422,
    );
  });

  it('renderiza plantillas y reporta sus errores', async () => {
    const { s } = await setup();
    await s.repo.createTemplate({
      key: 'tpl-a',
      channel: 'inbox',
      locale: 'es',
      subject: 'T {{deal.name}}',
      bodyText: 'B',
    });
    const ok = await preview(s, draft({ templateOverrides: { inbox: 'tpl-a' } }), {});
    expect(ok.rendered['inbox']).toMatchObject({
      source: 'template',
      templateKey: 'tpl-a',
      subject: 'T Acme',
    });
    const bad = await preview(s, draft({ templateOverrides: { inbox: 'no-existe' } }), {});
    expect(bad.warnings.some((w) => w.startsWith('inbox:template_error:'))).toBe(true);
    const none = await preview(s, draft(), {});
    expect(none.rendered['inbox']).toMatchObject({ source: 'none' });
    expect(none.warnings).toContain('inbox:no_content');
  });

  it('la prueba llega SÓLO al operador, marcada [TEST], sin condiciones ni throttle', async () => {
    const { s, create } = await setup();
    const rule = await create({
      content: { subject: 'Aviso {{deal.name}}', text: 'Texto' },
      action: { label: 'Ver', urlTemplate: '/d/{{resource.id}}' },
      conditions: { path: 'deal.name', op: 'eq', value: 'nunca' },
      throttle: { windowSeconds: 3600, key: 'recipient' },
      recipients: [{ type: 'users', userIds: ['u1', 'u2'] }],
    });
    const out = await s.rules.test(
      rule.id,
      { context: {}, resource: { type: 'deal', id: '5' } },
      'op',
    );
    expect(out).toMatchObject({
      status: 'ACCEPTED',
      rendered: {
        subject: '[TEST] Aviso Acme',
        text: 'Texto',
        actionLabel: 'Ver',
        actionUrl: '/d/5',
      },
    });
    expect(s.repo.notifications.map((n) => n.userId)).toEqual(['op']);
    expect(s.repo.notifications[0]?.data).toMatchObject({ test: true });
    await s.rules.test(rule.id, { context: {} }, 'op');
    expect(s.repo.notifications).toHaveLength(2);
  });

  it('la prueba falla con 422 sin contenido o plantilla rota, y 404 sin regla', async () => {
    const { s, create } = await setup();
    const none = await create();
    await expect(s.rules.test(none.id, { context: {} }, 'op')).rejects.toMatchObject({
      status: 422,
    });
    const broken = await create({ templateOverrides: { inbox: 'no-existe' } });
    await expect(s.rules.test(broken.id, { context: {} }, 'op')).rejects.toMatchObject({
      status: 422,
    });
    await expect(s.rules.test('x', { context: {} }, 'op')).rejects.toMatchObject({ status: 404 });
  });
});
