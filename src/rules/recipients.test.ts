import { describe, expect, it } from 'vitest';
import { addUsers, ruleInput } from '../../test/support/rules.js';
import { buildServices } from '../../test/support/services.js';
import type { RecipientSpec } from './rule.types.js';
import { buildScope } from './scope.js';

async function setup(env: Record<string, string> = {}) {
  const s = buildServices(env);
  await addUsers(s, [
    { id: 'u1', permissions: ['crm:deals.write'], tenant: 't1', unit: 'a' },
    { id: 'u2', permissions: ['crm:deals.write', 'crm:deals.read'], tenant: 't1', unit: 'b' },
    { id: 'u3', permissions: ['crm:deals.read'], tenant: 't2', unit: 'a' },
    { id: 'root', permissions: ['platform:admin'], tenant: 't9' },
  ]);
  return s;
}

const scopeOf = (context: Record<string, unknown>, actorId?: string) =>
  buildScope(
    { key: 'e.k', name: 'E' },
    { context, ...(actorId ? { actor: { id: actorId } } : {}) },
  );

const resolve = async (
  s: Awaited<ReturnType<typeof setup>>,
  recipients: RecipientSpec[],
  over: { excludeActor?: boolean; excludeUserIds?: string[] } = {},
  scope: { context?: Record<string, unknown>; actorId?: string } = {},
) =>
  s.ruleRecipients.resolve(
    ruleInput({ recipients, ...over }) as Parameters<typeof s.ruleRecipients.resolve>[0],
    scopeOf(scope.context ?? {}, scope.actorId),
  );

describe('RuleRecipients', () => {
  it('personas concretas: se conservan en orden y sin repetidos', async () => {
    const s = await setup();
    const r = await resolve(s, [{ type: 'users', userIds: ['u2', 'zz', 'u2', 'u1'] }]);
    expect(r.userIds).toEqual(['u2', 'zz', 'u1']);
    expect(r.bySpec).toEqual([{ type: 'users', count: 3 }]);
  });

  it('permiso: usuarios conocidos con el permiso (más platform:admin), en orden estable', async () => {
    const s = await setup();
    const r = await resolve(s, [{ type: 'permission', permissions: ['crm:deals.write'] }]);
    expect(r.userIds).toEqual(['root', 'u1', 'u2']);
  });

  it('varios permisos son un OR', async () => {
    const s = await setup();
    const r = await resolve(s, [
      { type: 'permission', permissions: ['crm:deals.read', 'crm:deals.write'] },
    ]);
    expect(new Set(r.userIds)).toEqual(new Set(['root', 'u1', 'u2', 'u3']));
    expect(r.userIds).toHaveLength(4);
  });

  it('contexto: id escalar, lista, números; ignora lo inválido con advertencia', async () => {
    const s = await setup();
    const r = await resolve(
      s,
      [
        { type: 'context', path: 'owner.id' },
        { type: 'context', path: 'watcherIds[]' },
        { type: 'context', path: 'nada' },
        { type: 'context', path: 'raro' },
      ],
      {},
      {
        context: {
          owner: { id: 'u1' },
          watcherIds: ['u2', 7, 'u2', '', { x: 1 }, null],
          raro: { a: 1 },
        },
      },
    );
    expect(r.userIds).toEqual(['u1', 'u2', '7']);
    expect(r.bySpec).toEqual([
      { type: 'context', count: 1 },
      { type: 'context', count: 2 },
      { type: 'context', count: 0 },
      { type: 'context', count: 0 },
    ]);
    expect(r.warnings).toEqual(
      expect.arrayContaining([
        'context_path_invalid:watcherIds[]',
        'context_path_missing:nada',
        'context_path_invalid:raro',
      ]),
    );
  });

  it('contexto: tope de 1000 ids por ruta', async () => {
    const s = await setup();
    const ids = Array.from({ length: 1200 }, (_, i) => `x${i}`);
    const r = await resolve(s, [{ type: 'context', path: 'ids' }], {});
    expect(r.userIds).toEqual([]);
    const big = await resolve(s, [{ type: 'context', path: 'ids' }], {}, { context: { ids } });
    expect(big.userIds).toHaveLength(1000);
    expect(big.warnings).toContain('context_path_truncated:ids');
  });

  it('id con caracteres de control o demasiado largo se descarta', async () => {
    const s = await setup();
    const r = await resolve(
      s,
      [{ type: 'context', path: 'ids' }],
      {},
      { context: { ids: ['ok', 'mal\nid', 'x'.repeat(129)] } },
    );
    expect(r.userIds).toEqual(['ok']);
  });

  it('jerarquía: tenant con variable del contexto', async () => {
    const s = await setup();
    const spec: RecipientSpec = {
      type: 'target',
      target: { type: 'TENANT', selectors: [{ tenant: '{{tenantId}}' }] },
    };
    expect((await resolve(s, [spec], {}, { context: { tenantId: 't1' } })).userIds.sort()).toEqual([
      'u1',
      'u2',
    ]);
    expect((await resolve(s, [spec], {}, { context: { tenantId: 't2' } })).userIds).toEqual(['u3']);
  });

  it('jerarquía: unidad dentro de un tenant, con permiso', async () => {
    const s = await setup();
    const spec: RecipientSpec = {
      type: 'target',
      target: { type: 'UNIT', selectors: [{ tenant: '{{tenantId}}', unit: '{{unitId}}' }] },
      permission: 'crm:deals.read',
    };
    expect(
      (await resolve(s, [spec], {}, { context: { tenantId: 't1', unitId: 'b' } })).userIds,
    ).toEqual(['u2']);
    expect(
      (await resolve(s, [spec], {}, { context: { tenantId: 't1', unitId: 'a' } })).userIds,
    ).toEqual([]);
  });

  it('jerarquía: un selector con variable faltante se descarta y avisa', async () => {
    const s = await setup();
    const spec: RecipientSpec = {
      type: 'target',
      target: { type: 'TENANT', selectors: [{ tenant: '{{tenantId}}' }, { tenant: 't2' }] },
    };
    const r = await resolve(s, [spec], {});
    expect(r.userIds).toEqual(['u3']);
    expect(r.warnings).toContain('target_selector_dropped:tenant');
    const none = await resolve(
      s,
      [{ type: 'target', target: { type: 'TENANT', selectors: [{ tenant: '{{x}}' }] } }],
      {},
    );
    expect(none.userIds).toEqual([]);
  });

  it('jerarquía: el selector renderizado vacío o inválido se descarta', async () => {
    const s = await setup();
    const spec: RecipientSpec = {
      type: 'target',
      target: { type: 'TENANT', selectors: [{ tenant: '{{t}}' }] },
    };
    expect((await resolve(s, [spec], {}, { context: { t: '' } })).userIds).toEqual([]);
    expect((await resolve(s, [spec], {}, { context: { t: 'a\nb' } })).userIds).toEqual([]);
    expect((await resolve(s, [spec], {}, { context: { t: { x: 1 } } })).userIds).toEqual([]);
  });

  it('jerarquía ALL (con y sin permiso)', async () => {
    const s = await setup();
    const all = await resolve(s, [{ type: 'target', target: { type: 'ALL', selectors: [] } }]);
    expect(all.userIds.sort()).toEqual(['root', 'u1', 'u2', 'u3']);
    const withPerm = await resolve(s, [
      { type: 'target', target: { type: 'ALL', selectors: [] }, permission: 'crm:deals.read' },
    ]);
    expect(new Set(withPerm.userIds)).toEqual(new Set(['root', 'u2', 'u3']));
  });

  it('unión de bloques: sin repetidos, en orden de aparición, con conteo por bloque', async () => {
    const s = await setup();
    const r = await resolve(
      s,
      [
        { type: 'users', userIds: ['u3', 'u1'] },
        { type: 'permission', permissions: ['crm:deals.write'] },
        { type: 'context', path: 'owner.id' },
      ],
      {},
      { context: { owner: { id: 'u1' } } },
    );
    expect(r.userIds).toEqual(['u3', 'u1', 'root', 'u2']);
    expect(r.bySpec).toEqual([
      { type: 'users', count: 2 },
      { type: 'permission', count: 3 },
      { type: 'context', count: 1 },
    ]);
  });

  it('excluye al actor sólo si la regla lo pide', async () => {
    const s = await setup();
    const specs: RecipientSpec[] = [{ type: 'users', userIds: ['u1', 'u2'] }];
    const withExclusion = await resolve(s, specs, { excludeActor: true }, { actorId: 'u1' });
    expect(withExclusion.userIds).toEqual(['u2']);
    expect(withExclusion.bySpec).toEqual([{ type: 'users', count: 1 }]);
    expect((await resolve(s, specs, { excludeActor: false }, { actorId: 'u1' })).userIds).toEqual([
      'u1',
      'u2',
    ]);
    expect((await resolve(s, specs, { excludeActor: true })).userIds).toEqual(['u1', 'u2']);
  });

  it('excluye la lista fija de personas en todos los bloques', async () => {
    const s = await setup();
    const r = await resolve(
      s,
      [
        { type: 'users', userIds: ['u1', 'u2'] },
        { type: 'permission', permissions: ['crm:deals.write'] },
      ],
      { excludeUserIds: ['u2', 'root'], excludeActor: false },
    );
    expect(r.userIds).toEqual(['u1']);
    expect(r.bySpec).toEqual([
      { type: 'users', count: 1 },
      { type: 'permission', count: 1 },
    ]);
  });

  it('respeta el tope RECIPIENT_MAX sobre la unión', async () => {
    const s = await setup({ RECIPIENT_MAX: '3' });
    await expect(
      resolve(s, [
        { type: 'users', userIds: ['a', 'b'] },
        { type: 'users', userIds: ['c', 'd'] },
      ]),
    ).rejects.toThrow(/RECIPIENT_MAX/);
    const ok = await resolve(s, [
      { type: 'users', userIds: ['a', 'b'] },
      { type: 'users', userIds: ['b', 'c'] },
    ]);
    expect(ok.userIds).toEqual(['a', 'b', 'c']);
  });

  it('el tope se aplica después de las exclusiones', async () => {
    const s = await setup({ RECIPIENT_MAX: '2' });
    const r = await resolve(s, [{ type: 'users', userIds: ['a', 'b', 'c'] }], {
      excludeUserIds: ['c'],
    });
    expect(r.userIds).toEqual(['a', 'b']);
  });

  it('el tope también corta una jerarquía que alcanza demasiados usuarios', async () => {
    const s = await setup({ RECIPIENT_MAX: '2' });
    await expect(
      resolve(s, [{ type: 'target', target: { type: 'ALL', selectors: [] } }]),
    ).rejects.toThrow(/RECIPIENT_MAX/);
  });

  it('es determinístico', async () => {
    const s = await setup();
    const specs: RecipientSpec[] = [
      { type: 'permission', permissions: ['crm:deals.read'] },
      { type: 'users', userIds: ['zz'] },
    ];
    expect((await resolve(s, specs)).userIds).toEqual((await resolve(s, specs)).userIds);
  });
});
