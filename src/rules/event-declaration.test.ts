import { describe, expect, it } from 'vitest';
import { addEvent } from '../../test/support/rules.js';
import { buildServices } from '../../test/support/services.js';
import { DEFAULT_RULES, SEED_ACTOR } from './default-rules.js';
import { definitionsSchema, ruleSchemas } from './rule.dto.js';

const item = (over: Record<string, unknown> = {}) => ({
  key: 'crm.deal.created',
  name: 'Deal creado',
  defaultChannels: ['inbox'],
  contextSchema: [{ path: 'deal.name', type: 'string', label: 'Nombre' }],
  resourceType: 'deal',
  ...over,
});
const parse = (events: unknown[]) => definitionsSchema.parse({ events });

describe('declaración de eventos (PUT definitions)', () => {
  it('crea con el source del llamador y valores por defecto', async () => {
    const s = buildServices();
    const out = await s.declarations.declare('crm', parse([item()]));
    expect(out).toEqual({
      source: 'crm',
      results: [{ key: 'crm.deal.created', status: 'created' }],
    });
    expect(s.messaging.events[0]).toMatchObject({
      source: 'crm',
      category: 'crm',
      severity: 'info',
      mandatory: false,
      active: true,
      resourceType: 'deal',
      createdBy: 'service:crm',
      templates: {},
      system: false,
    });
  });

  it('403 si alguna clave no lleva el prefijo del source, sin declarar ninguna', async () => {
    const s = buildServices();
    await expect(
      s.declarations.declare('crm', parse([item(), item({ key: 'billing.invoice.paid' })])),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      s.declarations.declare('crm', parse([item({ key: 'crmx.a' })])),
    ).rejects.toMatchObject({ status: 403 });
    expect(s.messaging.events).toHaveLength(0);
  });

  it('usa el alias de source configurado', async () => {
    const s = buildServices({ EVENT_SOURCE_ALIASES: 'crm-bff=crm' });
    expect((await s.declarations.declare('crm-bff', parse([item()]))).source).toBe('crm');
    await expect(
      s.declarations.declare('crm-bff', parse([item({ key: 'crm-bff.x' })])),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('re-declarar sin cambios no toca nada; con cambios actualiza sólo el contrato', async () => {
    const s = buildServices();
    await s.declarations.declare('crm', parse([item()]));
    const created = s.messaging.events[0];
    if (!created) throw new Error('sin evento');
    created.defaultChannels = ['inbox', 'email'];
    created.mandatory = true;
    created.templates = { inbox: 'mi-plantilla' };
    created.active = false;
    created.severity = 'warning';
    expect((await s.declarations.declare('crm', parse([item()]))).results[0]?.status).toBe(
      'unchanged',
    );
    expect(created.version).toBe(1);
    const schema = [
      { path: 'deal.name', type: 'string', label: 'Nombre' },
      { path: 'deal.id', type: 'id', label: 'Id' },
    ];
    const changed = await s.declarations.declare(
      'crm',
      parse([
        item({
          name: 'Deal creado (v2)',
          description: 'nuevo',
          contextSchema: schema,
          defaultChannels: ['sms'],
          mandatory: false,
        }),
      ]),
    );
    expect(changed.results[0]?.status).toBe('updated');
    expect(created).toMatchObject({
      name: 'Deal creado (v2)',
      description: 'nuevo',
      version: 2,
      updatedBy: 'service:crm',
      defaultChannels: ['inbox', 'email'],
      mandatory: true,
      templates: { inbox: 'mi-plantilla' },
      active: false,
      severity: 'warning',
    });
    expect(created.contextSchema).toHaveLength(2);
  });

  it('rechaza claves de otro source o de sistema', async () => {
    const s = buildServices();
    await addEvent(s, { key: 'crm.deal.foreign', source: 'otro' });
    await addEvent(s, { key: 'crm.deal.system', source: null, system: true });
    const out = await s.declarations.declare(
      'crm',
      parse([item({ key: 'crm.deal.foreign' }), item({ key: 'crm.deal.system' })]),
    );
    expect(out.results).toEqual([
      { key: 'crm.deal.foreign', status: 'rejected', reason: 'owned_by:otro' },
      { key: 'crm.deal.system', status: 'rejected', reason: 'owned_by:system' },
    ]);
  });

  it('adopta un evento sin source creado por un operador', async () => {
    const s = buildServices();
    await addEvent(s, { key: 'crm.deal.created', source: null, name: 'Deal creado' });
    const out = await s.declarations.declare('crm', parse([item()]));
    expect(out.results[0]?.status).toBe('adopted');
    expect(s.messaging.events[0]).toMatchObject({ source: 'crm', resourceType: 'deal' });
  });

  it('informa un conflicto de versión concurrente sin fallar el lote', async () => {
    const s = buildServices();
    await s.declarations.declare('crm', parse([item()]));
    s.messaging.updateEvent = () => Promise.resolve('conflict' as const);
    const out = await s.declarations.declare(
      'crm',
      parse([item({ name: 'otro' }), item({ key: 'crm.deal.b' })]),
    );
    expect(out.results.map((r) => r.status)).toEqual(['rejected', 'created']);
  });

  it('valida el cuerpo', () => {
    const bad = (over: Record<string, unknown>) =>
      definitionsSchema.safeParse({ events: [item(over)] }).success;
    expect(definitionsSchema.safeParse({ events: [] }).success).toBe(false);
    expect(bad({ defaultChannels: [] })).toBe(false);
    expect(bad({ key: 'Mala Clave' })).toBe(false);
    expect(bad({ extra: 1 })).toBe(false);
    expect(
      bad({
        contextSchema: [
          { path: 'a', type: 'id', label: 'A' },
          { path: 'a', type: 'id', label: 'B' },
        ],
      }),
    ).toBe(false);
    expect(bad({ contextSchema: [{ path: 'a', type: 'color', label: 'A' }] })).toBe(false);
  });
});

describe('reglas por defecto (semilla idempotente)', () => {
  const ASSIGNED = 'crm.deal.assigned';
  const OVERDUE = 'crm.activity.overdue';
  const decl = (key: string) => parse([{ key, name: key, defaultChannels: ['inbox'] }]);
  const rulesOf = (s: ReturnType<typeof buildServices>, key: string) =>
    s.messaging.rules.filter((r) => r.eventKey === key);
  const withSeed = () => buildServices({ SEED_DEFAULT_RULES: 'true' });

  it('no siembra si el evento todavía no existe', async () => {
    const s = withSeed();
    await s.seeder.onApplicationBootstrap();
    expect(s.messaging.rules).toHaveLength(0);
    expect(await s.seeder.seedRules(ASSIGNED)).toBe(0);
  });

  it('siembra al declarar el evento, con el contenido de crm', async () => {
    const s = withSeed();
    await s.declarations.declare('crm', decl(OVERDUE));
    expect(rulesOf(s, OVERDUE)).toHaveLength(1);
    expect(rulesOf(s, OVERDUE)[0]).toMatchObject({
      createdBy: SEED_ACTOR,
      version: 1,
      severity: 'warning',
      category: 'crm',
      recipients: [{ type: 'context', path: 'owner.id' }],
      content: { subject: 'Actividad vencida', text: '{{activity.subject}}' },
      action: { label: 'Ver actividades', urlTemplate: '/crm/activities?overdue=true' },
    });
    await s.declarations.declare('crm', decl(ASSIGNED));
    expect(rulesOf(s, ASSIGNED)[0]).toMatchObject({
      severity: 'info',
      category: 'crm',
      content: { subject: 'Se te asignó un deal', text: '{{deal.name}}' },
      action: { label: 'Ver deal', urlTemplate: '/crm/deals/{{resource.id}}' },
    });
  });

  it('es idempotente: re-declarar o reiniciar no duplica', async () => {
    const s = withSeed();
    await s.declarations.declare('crm', decl(ASSIGNED));
    await s.declarations.declare('crm', decl(ASSIGNED));
    await s.seeder.onApplicationBootstrap();
    await s.seeder.onApplicationBootstrap();
    expect(rulesOf(s, ASSIGNED)).toHaveLength(1);
    expect(rulesOf(s, ASSIGNED)[0]?.version).toBe(1);
  });

  it('siembra al arrancar cuando el evento ya existe y al adoptarlo', async () => {
    const s = withSeed();
    await addEvent(s, { key: OVERDUE, source: null });
    await s.seeder.onApplicationBootstrap();
    expect(rulesOf(s, OVERDUE)).toHaveLength(1);
    const adopt = withSeed();
    await addEvent(adopt, { key: ASSIGNED, source: null });
    expect((await adopt.declarations.declare('crm', decl(ASSIGNED))).results[0]?.status).toBe(
      'adopted',
    );
    expect(rulesOf(adopt, ASSIGNED)).toHaveLength(1);
  });

  it('actualiza la regla sembrada sin ediciones (versión 1 por el seed) y adopta la de la versión anterior', async () => {
    const s = withSeed();
    await addEvent(s, { key: ASSIGNED });
    const legacy = await s.messaging.createRule({
      ...(DEFAULT_RULES[0]?.rule as NonNullable<(typeof DEFAULT_RULES)[0]>['rule']),
      eventKey: ASSIGNED,
      createdBy: SEED_ACTOR,
      severity: null,
      category: null,
      content: {
        subject: 'Se te asignó un deal',
        text: 'Se te asignó un deal. Abrilo para ver el detalle.',
      },
    });
    await s.seeder.seedRules(ASSIGNED);
    expect(rulesOf(s, ASSIGNED)).toHaveLength(1);
    expect(s.messaging.rules[0]).toMatchObject({
      id: legacy.id,
      content: { text: '{{deal.name}}' },
      severity: 'info',
      category: 'crm',
      version: 2,
    });
    await s.seeder.seedRules(ASSIGNED);
    expect(s.messaging.rules[0]?.version).toBe(2); // idempotente
  });

  it('no pisa lo que editó el operador', async () => {
    const s = withSeed();
    await addEvent(s, { key: ASSIGNED });
    await s.seeder.seedRules(ASSIGNED);
    const rule = s.messaging.rules[0];
    if (!rule) throw new Error('sin regla');
    await s.messaging.updateRule(
      rule.id,
      { content: { text: 'mío' }, active: false },
      undefined,
      'op',
    );
    await s.seeder.seedRules(ASSIGNED);
    await s.seeder.onApplicationBootstrap();
    expect(rulesOf(s, ASSIGNED)).toHaveLength(1);
    expect(rule).toMatchObject({
      content: { text: 'mío' },
      active: false,
      version: 2,
      updatedBy: 'op',
    });
    // creada por un operador con el mismo nombre: no es la sembrada
    const other = withSeed();
    await addEvent(other, { key: ASSIGNED });
    const mine = await other.messaging.createRule({
      ...(DEFAULT_RULES[0]?.rule as NonNullable<(typeof DEFAULT_RULES)[0]>['rule']),
      eventKey: ASSIGNED,
      createdBy: 'op',
      content: { text: 'mía' },
    });
    await other.seeder.seedRules(ASSIGNED);
    expect(other.messaging.rules.find((r) => r.id === mine.id)?.content).toEqual({ text: 'mía' });
  });

  it('el borrado de una regla sembrada se respeta: no se vuelve a sembrar', async () => {
    const s = withSeed();
    await s.declarations.declare('crm', decl(ASSIGNED));
    const rule = rulesOf(s, ASSIGNED)[0];
    if (!rule) throw new Error('sin regla');
    await s.rules.remove(rule.id);
    expect([...s.messaging.seeds.values()][0]?.deletedAt).toBeInstanceOf(Date);
    await s.declarations.declare('crm', decl(ASSIGNED));
    await s.seeder.onApplicationBootstrap();
    await s.seeder.onApplicationBootstrap();
    expect(rulesOf(s, ASSIGNED)).toHaveLength(0);
  });

  it('un borrado fuera del servicio (regla ausente con marca) también se respeta', async () => {
    const s = withSeed();
    await s.declarations.declare('crm', decl(ASSIGNED));
    s.messaging.rules = [];
    await s.seeder.seedRules(ASSIGNED);
    expect(rulesOf(s, ASSIGNED)).toHaveLength(0);
    expect([...s.messaging.seeds.values()][0]?.deletedAt).toBeInstanceOf(Date);
  });

  it('restore re-crea una sola vez las que faltan, de un evento o de todos', async () => {
    const s = withSeed();
    await s.declarations.declare('crm', parse([...decl(ASSIGNED).events, ...decl(OVERDUE).events]));
    for (const r of [...s.messaging.rules]) await s.rules.remove(r.id);
    expect(s.messaging.rules).toHaveLength(0);

    const one = await s.seeder.restore('op-1', ASSIGNED);
    expect(one.restored.map((r) => r.eventKey)).toEqual([ASSIGNED]);
    expect(rulesOf(s, ASSIGNED)).toHaveLength(1);
    expect(rulesOf(s, ASSIGNED)[0]).toMatchObject({ createdBy: 'op-1', version: 1 });
    expect(rulesOf(s, OVERDUE)).toHaveLength(0);
    expect((await s.seeder.restore('op-1', ASSIGNED)).restored).toEqual([]);

    const all = await s.seeder.restore('op-1');
    expect(all.restored.map((r) => r.eventKey)).toEqual([OVERDUE]);
    expect((await s.seeder.restore('op-1')).restored).toEqual([]);
    expect(s.messaging.rules).toHaveLength(2);
    // restaurada, vuelve a ser una regla normal: un nuevo borrado también se respeta
    await s.rules.remove(rulesOf(s, ASSIGNED)[0]?.id as string);
    await s.seeder.seedRules(ASSIGNED);
    expect(rulesOf(s, ASSIGNED)).toHaveLength(0);
  });

  it('restore también crea las que nunca se sembraron y no toca las existentes ni eventos inexistentes', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'false' });
    await addEvent(s, { key: ASSIGNED });
    expect((await s.seeder.restore('op')).restored.map((r) => r.eventKey)).toEqual([ASSIGNED]);
    const edited = s.messaging.rules[0];
    if (edited) edited.content = { text: 'mío' };
    expect((await s.seeder.restore('op')).restored).toEqual([]);
    expect(s.messaging.rules[0]?.content).toEqual({ text: 'mío' });
  });

  it('SEED_DEFAULT_RULES=false no siembra nada', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'false' });
    await s.declarations.declare('crm', decl(ASSIGNED));
    expect(s.messaging.rules).toHaveLength(0);
  });

  it('con el lock tomado por otra réplica no duplica ni falla', async () => {
    const s = withSeed();
    await addEvent(s, { key: ASSIGNED });
    s.repo.lockHeld = true;
    expect(await s.seeder.seedRules(ASSIGNED)).toBe(0);
    s.repo.lockHeld = false;
    expect(await s.seeder.seedRules(ASSIGNED)).toBe(1);
  });

  it('las reglas por defecto son válidas contra el esquema y sus avisos funcionan de punta a punta', async () => {
    const schemas = ruleSchemas({ specsMax: 20, selectorsMax: 100 });
    for (const { eventKey, rule } of DEFAULT_RULES) {
      expect(schemas.create.safeParse({ ...rule, eventKey }).success).toBe(true);
    }
    const s = withSeed();
    await s.declarations.declare('crm', decl(OVERDUE));
    const res = await s.emissions.emit(
      {
        eventKey: OVERDUE,
        resource: { type: 'activity', id: 'a1' },
        context: { owner: { id: 'u1' }, activity: { subject: 'Llamar' } },
      },
      'k-0000001',
      { id: 'crm' },
    );
    expect(res.status).toBe('PROCESSED');
    expect(s.repo.notifications[0]).toMatchObject({
      userId: 'u1',
      title: 'Actividad vencida',
      body: 'Llamar',
      severity: 'warning',
      category: 'crm',
      actionUrl: '/crm/activities?overdue=true',
    });
  });
});
