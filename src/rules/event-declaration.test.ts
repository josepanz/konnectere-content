import { describe, expect, it } from 'vitest';
import { addEvent } from '../../test/support/rules.js';
import { buildServices } from '../../test/support/services.js';
import { DEFAULT_EVENTS } from './default-rules.js';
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
  const key = DEFAULT_EVENTS[0]?.event.key ?? '';

  it('siembra al arrancar una sola vez, aunque el operador las borre', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'true' });
    await s.seeder.onApplicationBootstrap();
    expect(s.messaging.events.map((e) => e.key)).toContain(key);
    expect(s.messaging.rules).toHaveLength(1);
    expect(s.messaging.rules[0]).toMatchObject({
      eventKey: key,
      createdBy: 'system:seed',
      recipients: [{ type: 'context', path: 'assignee.id' }],
    });
    await s.seeder.onApplicationBootstrap();
    expect(s.messaging.rules).toHaveLength(1);
    s.messaging.rules = [];
    await s.seeder.onApplicationBootstrap();
    expect(s.messaging.rules).toHaveLength(0);
  });

  it('la regla sembrada avisa a quien recibe el deal con el enlace al recurso', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'true' });
    await s.seeder.onApplicationBootstrap();
    await s.declarations.declare(
      'crm',
      parse([{ key, name: 'Deal asignado', defaultChannels: ['inbox'] }]),
    );
    expect(s.messaging.events.find((e) => e.key === key)?.source).toBe('crm');
    const res = await s.emissions.emit(
      {
        eventKey: key,
        actor: { id: 'boss' },
        resource: { type: 'deal', id: '42' },
        context: { assignee: { id: 'u1' } },
      },
      'k-0000001',
      { id: 'crm' },
    );
    expect(res.status).toBe('PROCESSED');
    expect(s.repo.notifications[0]).toMatchObject({
      userId: 'u1',
      actionLabel: 'Ver deal',
      actionUrl: '/crm/deals/42',
    });
  });

  it('si el productor declara primero, el evento nuevo recibe sus reglas por defecto', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'true' });
    const decl = parse([{ key, name: 'Deal asignado', defaultChannels: ['inbox'] }]);
    await s.declarations.declare('crm', decl);
    await s.declarations.declare('crm', decl);
    expect(s.messaging.rules).toHaveLength(1);
  });

  it('SEED_DEFAULT_RULES=false no siembra nada', async () => {
    const s = buildServices({ SEED_DEFAULT_RULES: 'false' });
    await s.seeder.onApplicationBootstrap();
    expect(s.messaging.events).toHaveLength(0);
    expect(await s.seeder.seedRules(key)).toBe(0);
  });

  it('las reglas por defecto son válidas contra el esquema', () => {
    const schemas = ruleSchemas({ specsMax: 20, selectorsMax: 100 });
    for (const { event, rules } of DEFAULT_EVENTS) {
      for (const rule of rules) {
        expect(schemas.create.safeParse({ ...rule, eventKey: event.key }).success).toBe(true);
      }
    }
  });
});
