import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaContentRepository } from '../../src/repository/prisma-content.repository.js';
import { PrismaMessagingRepository } from '../../src/repository/prisma-messaging.repository.js';
import type { NewRule } from '../../src/rules/rule.types.js';

// Requiere Postgres con las migraciones aplicadas. En CI (`CI=true`) no se saltea: sin TEST_DATABASE_URL falla.
const url = process.env.TEST_DATABASE_URL ?? '';
const enabled = url !== '' || Boolean(process.env.CI);
const run = randomUUID().slice(0, 8);

const rule = (over: Partial<NewRule> = {}): NewRule => ({
  eventKey: `it.${run}.event`,
  name: 'regla',
  description: null,
  active: true,
  priority: 100,
  conditions: { path: 'a', op: 'eq', value: 1 },
  recipients: [{ type: 'context', path: 'owner.id' }],
  excludeActor: true,
  excludeUserIds: [],
  channels: [],
  templateOverrides: null,
  content: { subject: 's', text: 't' },
  action: { label: 'Ver', urlTemplate: '/x/{{resource.id}}' },
  category: null,
  severity: null,
  throttle: { windowSeconds: 60, key: 'recipient' },
  createdBy: 'it',
  ...over,
});

describe.skipIf(!enabled)('motor de reglas (Postgres real)', () => {
  it('TEST_DATABASE_URL está definida', () => {
    expect(url).not.toBe('');
  });
  if (url === '') return;

  const content = new PrismaContentRepository(url);
  const repo = new PrismaMessagingRepository(content.prisma);
  afterAll(() => content.onModuleDestroy());

  it('reglas: alta, orden, parche versionado, nulos y borrado, con auditoría de datos', async () => {
    const a = await repo.createRule(
      rule({ name: 'a', priority: 2, channels: ['inbox', 'email'], severity: 'warning' }),
    );
    const b = await repo.createRule(
      rule({
        name: 'b',
        priority: 1,
        conditions: null,
        content: null,
        action: null,
        throttle: null,
      }),
    );
    expect(a).toMatchObject({
      version: 1,
      channels: ['inbox', 'email'],
      severity: 'warning',
      conditions: { op: 'eq' },
    });
    expect(b).toMatchObject({ conditions: null, content: null, throttle: null, channels: [] });
    expect((await repo.listActiveRules(a.eventKey, 10)).map((r) => r.name)).toEqual(['b', 'a']);

    const patched = await repo.updateRule(
      a.id,
      { name: 'a2', throttle: null, channels: [] },
      1,
      'op',
    );
    expect(patched).toMatchObject({
      name: 'a2',
      throttle: null,
      channels: [],
      version: 2,
      updatedBy: 'op',
    });
    expect(await repo.updateRule(a.id, { name: 'x' }, 1, 'op')).toBe('conflict');
    expect(await repo.updateRule(randomUUID(), { name: 'x' }, undefined, 'op')).toBeNull();
    await repo.updateRule(b.id, { active: false }, undefined, 'op');
    expect((await repo.listActiveRules(a.eventKey, 10)).map((r) => r.name)).toEqual(['a2']);
    expect((await repo.countRulesByEvent()).get(a.eventKey)).toEqual({ total: 2, active: 1 });

    const log = await content.prisma.$queryRawUnsafe<{ operation: string }[]>(
      `SELECT operation FROM data_audit_log WHERE table_name = 'notification_rule' AND record_id = $1 ORDER BY seq`,
      a.id,
    );
    expect(log.map((l) => l.operation)).toEqual(['I', 'U']);

    expect(await repo.deleteRule(a.id)).toBe(true);
    expect(await repo.deleteRule(a.id)).toBe(false);
    const deleted = await content.prisma.$queryRawUnsafe<{ operation: string }[]>(
      `SELECT operation FROM data_audit_log WHERE table_name = 'notification_rule' AND record_id = $1 ORDER BY seq DESC LIMIT 1`,
      a.id,
    );
    expect(deleted[0]?.operation).toBe('D');
    await repo.deleteRule(b.id);
  });

  it('emisiones: idempotencia por (source, clave), cola con reclamo condicional y retención', async () => {
    const input = {
      source: `it-${run}`,
      eventKey: `it.${run}.event`,
      idempotencyKey: 'key-0001',
      actorId: 'boss',
      resourceType: 'deal',
      resourceId: '7',
      context: { a: 1 },
      pendingInput: { context: { a: 1 }, occurredAt: new Date().toISOString() },
      occurredAt: new Date(),
      traceId: null,
      status: 'PROCESSING' as const,
    };
    const first = await repo.insertEmission(input);
    expect(first.created).toBe(true);
    const again = await repo.insertEmission(input);
    expect(again).toMatchObject({ created: false });
    expect(again.record.id).toBe(first.record.id);
    expect((await repo.insertEmission({ ...input, source: `other-${run}` })).created).toBe(true);

    expect(await repo.queueEmission(first.record.id, 1, 3)).toBe(true);
    expect(await repo.queueEmission(first.record.id, 1, 3)).toBe(false);
    expect(await repo.listQueuedEmissionIds(100)).toContain(first.record.id);
    const claims = await Promise.all([
      repo.claimEmission(first.record.id),
      repo.claimEmission(first.record.id),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);

    await repo.finishEmission(first.record.id, {
      status: 'PARTIAL',
      rulesMatched: 1,
      recipients: 3,
      deliveries: { inbox: { sent: 2, skipped: 0, failed: 1 } },
      evaluation: [],
      error: null,
    });
    const done = await repo.findEmission(first.record.id);
    expect(done).toMatchObject({ status: 'PARTIAL', pendingInput: null, recipients: 3 });
    expect(done?.deliveries.inbox).toEqual({ sent: 2, skipped: 0, failed: 1 });

    const list = await repo.listEmissions({
      eventKey: input.eventKey,
      source: input.source,
      limit: 10,
    });
    expect(list.map((e) => e.id)).toEqual([first.record.id]);

    expect(await repo.requeueStuckEmissions(new Date(Date.now() + 60_000))).toBeGreaterThanOrEqual(
      0,
    );
    expect(await repo.purgeEmissions(new Date(Date.now() + 60_000))).toBeGreaterThanOrEqual(1);
    expect(await repo.findEmission(first.record.id)).toBeNull();
  });

  it('throttle: ventana atómica por clave y purga', async () => {
    const ruleId = randomUUID();
    const now = new Date();
    expect(await repo.claimThrottle(ruleId, ['u1', 'u2'], 60_000, now)).toEqual(['u1', 'u2']);
    expect(await repo.claimThrottle(ruleId, ['u1', 'u3'], 60_000, now)).toEqual(['u3']);
    const racing = await Promise.all([
      repo.claimThrottle(ruleId, ['u9'], 60_000, now),
      repo.claimThrottle(ruleId, ['u9'], 60_000, now),
    ]);
    expect(racing.flat()).toEqual(['u9']);
    const later = new Date(now.getTime() + 61_000);
    expect(await repo.claimThrottle(ruleId, ['u1'], 60_000, later)).toEqual(['u1']);
    expect(await repo.purgeThrottles(new Date(later.getTime() + 120_000))).toBeGreaterThanOrEqual(
      4,
    );
  });

  it('eventos: campos nuevos y preferencias desactivadas', async () => {
    const key = `it.${run}.ev2`;
    const created = await repo.createEvent({
      key,
      name: 'E',
      description: '',
      category: 'x',
      severity: 'info',
      mandatory: false,
      defaultChannels: ['inbox'],
      templates: {},
      active: true,
      source: 'it',
      contextSchema: [{ path: 'a.b', type: 'id', label: 'A' }],
      resourceType: 'deal',
      createdBy: 'it',
    });
    expect(created).toMatchObject({
      source: 'it',
      resourceType: 'deal',
      contextSchema: [{ path: 'a.b' }],
    });
    const user = `u-${run}`;
    await repo.setPreferences(user, [
      { eventKey: key, channel: 'inbox', enabled: false },
      { eventKey: key, channel: 'email', enabled: true },
    ]);
    expect(await repo.listDisabledChannels(key, [user, 'otro'])).toEqual([
      { userId: user, channel: 'inbox' },
    ]);
    if (created) await repo.deleteEvent(created.id);
  });

  it('usuarios conocidos: búsqueda por id o nombre y permisos vistos', async () => {
    const id = `zz-${run}`;
    await content.touchUser(id, ['it:perm.a', 'it:perm.b'], `Nombre ${run}`);
    expect((await content.searchKnownUsers(run, 10)).map((u) => u.userId)).toContain(id);
    expect((await content.searchKnownUsers(`NOMBRE ${run}`, 10))[0]).toMatchObject({
      userId: id,
      username: `Nombre ${run}`,
    });
    expect(await content.listKnownPermissions()).toEqual(
      expect.arrayContaining(['it:perm.a', 'it:perm.b']),
    );
  });

  it('rule_seed: marca (evento, seedKey) -> regla y la actualiza', async () => {
    const eventKey = `it.${run}.seed`;
    expect(await repo.findRuleSeed(eventKey, 'k')).toBeNull();
    const a = await repo.createRule(rule({ eventKey }));
    await repo.setRuleSeed(eventKey, 'k', a.id);
    expect(await repo.findRuleSeed(eventKey, 'k')).toMatchObject({ ruleId: a.id, deletedAt: null });
    await repo.markRuleSeedDeleted(a.id);
    expect((await repo.findRuleSeed(eventKey, 'k'))?.deletedAt).toBeInstanceOf(Date);
    const b = await repo.createRule(rule({ eventKey }));
    await repo.setRuleSeed(eventKey, 'k', b.id);
    expect(await repo.findRuleSeed(eventKey, 'k')).toMatchObject({ ruleId: b.id, deletedAt: null });
    await repo.deleteRule(a.id);
    await repo.deleteRule(b.id);
  });
});
