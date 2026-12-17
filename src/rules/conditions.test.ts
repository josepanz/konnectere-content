import { describe, expect, it } from 'vitest';
import { type Condition, conditionSchema, evaluateConditions } from './conditions.js';

const ctx = {
  stage: 'won',
  amount: 1500,
  priority: '3',
  score: 0,
  flag: false,
  nothing: null,
  tags: ['vip', 'late'],
  owner: { id: 'u1', name: 'Ana Pérez' },
  due: '2026-12-10T10:00:00Z',
  changes: {
    stage: { before: 'open', after: 'won' },
    'owner.id': { before: 'u1', after: 'u1' },
    amount: { before: 100, after: 200 },
  },
};
const match = (c: Condition | null | undefined, context: unknown = ctx) =>
  evaluateConditions(c, context).matched;
const leaf = (path: string, op: string, value?: unknown) =>
  ({ path, op, ...(value === undefined ? {} : { value }) }) as Condition;

describe('evaluateConditions: hojas', () => {
  it('sin condiciones siempre coincide', () => {
    expect(match(null)).toBe(true);
    expect(match(undefined)).toBe(true);
  });

  it.each([
    ['eq texto', leaf('stage', 'eq', 'won'), true],
    ['eq distinto', leaf('stage', 'eq', 'lost'), false],
    ['eq número', leaf('amount', 'eq', 1500), true],
    ['eq no mezcla tipos', leaf('priority', 'eq', 3), false],
    ['eq booleano', leaf('flag', 'eq', false), true],
    ['eq null', leaf('nothing', 'eq', null), true],
    ['eq ruta anidada', leaf('owner.id', 'eq', 'u1'), true],
    ['eq ruta ausente', leaf('missing.path', 'eq', 'x'), false],
    ['neq distinto', leaf('stage', 'neq', 'lost'), true],
    ['neq igual', leaf('stage', 'neq', 'won'), false],
    ['neq ausente cuenta como distinto', leaf('missing', 'neq', 'x'), true],
    ['in presente', leaf('stage', 'in', ['won', 'lost']), true],
    ['in ausente', leaf('stage', 'in', ['open']), false],
    ['in sobre lista interseca', leaf('tags', 'in', ['vip']), true],
    ['in sobre lista sin intersección', leaf('tags', 'in', ['x']), false],
    ['nin presente', leaf('stage', 'nin', ['won']), false],
    ['nin ausente', leaf('stage', 'nin', ['open']), true],
    ['nin ruta ausente', leaf('missing', 'nin', ['a']), true],
    ['exists presente', leaf('stage', 'exists'), true],
    ['exists con falsy 0', leaf('score', 'exists'), true],
    ['exists con false', leaf('flag', 'exists'), true],
    ['exists con null', leaf('nothing', 'exists'), false],
    ['exists ausente', leaf('missing', 'exists'), false],
    ['exists false con ausente', leaf('missing', 'exists', false), true],
    ['exists false con presente', leaf('stage', 'exists', false), false],
    ['gt número', leaf('amount', 'gt', 1000), true],
    ['gt igual', leaf('amount', 'gt', 1500), false],
    ['gte igual', leaf('amount', 'gte', 1500), true],
    ['lt', leaf('amount', 'lt', 2000), true],
    ['lt falso', leaf('amount', 'lt', 1500), false],
    ['lte igual', leaf('amount', 'lte', 1500), true],
    ['gt número vs texto numérico', leaf('priority', 'gt', 2), true],
    ['gt fecha ISO', leaf('due', 'gt', '2026-12-01'), true],
    ['lt fecha ISO', leaf('due', 'lt', '2026-12-01T00:00:00Z'), false],
    ['gt texto lexicográfico', leaf('stage', 'gt', 'open'), true],
    ['gt incomparable', leaf('stage', 'gt', 5), false],
    ['gt ausente', leaf('missing', 'gt', 1), false],
    ['gt sobre lista', leaf('tags', 'gt', 1), false],
    ['contains texto', leaf('owner.name', 'contains', 'Pérez'), true],
    ['contains distingue mayúsculas', leaf('owner.name', 'contains', 'pérez'), false],
    ['contains lista', leaf('tags', 'contains', 'vip'), true],
    ['contains lista ausente', leaf('tags', 'contains', 'zzz'), false],
    ['contains sobre número', leaf('amount', 'contains', '5'), false],
    ['contains valor no texto sobre texto', leaf('owner.name', 'contains', 1), false],
  ])('%s', (_name, condition, expected) => {
    expect(match(condition)).toBe(expected);
  });

  it('changed mira context.changes', () => {
    expect(match(leaf('stage', 'changed'))).toBe(true);
    expect(match(leaf('owner.id', 'changed'))).toBe(false); // before === after
    expect(match(leaf('priority', 'changed'))).toBe(false); // sin entrada
    expect(match(leaf('stage', 'changed', { from: 'open', to: 'won' }))).toBe(true);
    expect(match(leaf('stage', 'changed', { to: 'lost' }))).toBe(false);
    expect(match(leaf('stage', 'changed', { from: 'x' }))).toBe(false);
    expect(match(leaf('amount', 'changed', { from: 100 }))).toBe(true);
  });

  it('changed sin changes en el contexto no coincide', () => {
    expect(match(leaf('stage', 'changed'), { stage: 'won' })).toBe(false);
    expect(match(leaf('stage', 'changed'), { changes: 'x' })).toBe(false);
  });

  it('no atraviesa el prototipo', () => {
    expect(match(leaf('constructor', 'exists'), {})).toBe(false);
    expect(match(leaf('__proto__.polluted', 'exists'), {})).toBe(false);
    expect(match(leaf('a.toString', 'exists'), { a: {} })).toBe(false);
  });

  it('el rastro informa lo comparado y recorta valores largos', () => {
    const trace = evaluateConditions(leaf('stage', 'eq', 'lost'), ctx);
    expect(trace).toMatchObject({
      kind: 'leaf',
      matched: false,
      path: 'stage',
      op: 'eq',
      actual: 'won',
      expected: 'lost',
    });
    const long = evaluateConditions(leaf('t', 'eq', 'x'), { t: 'y'.repeat(300) });
    expect(String(long.actual)).toHaveLength(121);
    const obj = evaluateConditions(leaf('o', 'exists'), { o: { a: 'z'.repeat(300) } });
    expect(String(obj.actual).length).toBeLessThanOrEqual(120);
  });
});

describe('evaluateConditions: composición', () => {
  const won = leaf('stage', 'eq', 'won');
  const big = leaf('amount', 'gt', 1000);
  const lost = leaf('stage', 'eq', 'lost');

  it('all / any / not', () => {
    expect(match({ all: [won, big] })).toBe(true);
    expect(match({ all: [won, lost] })).toBe(false);
    expect(match({ any: [lost, big] })).toBe(true);
    expect(match({ any: [lost, leaf('amount', 'lt', 1)] })).toBe(false);
    expect(match({ not: lost })).toBe(true);
    expect(match({ not: won })).toBe(false);
  });

  it('anidado y con rastro por nodo', () => {
    const tree: Condition = { all: [won, { any: [lost, { not: leaf('amount', 'lt', 10) }] }] };
    const trace = evaluateConditions(tree, ctx);
    expect(trace.matched).toBe(true);
    expect(trace.kind).toBe('all');
    expect(trace.children).toHaveLength(2);
    expect(trace.children?.[1]?.children?.map((c) => c.matched)).toEqual([false, true]);
  });
});

describe('conditionSchema', () => {
  const ok = (c: unknown) => conditionSchema.safeParse(c).success;

  it('acepta árboles y hojas válidas', () => {
    expect(ok(leaf('a', 'eq', 1))).toBe(true);
    expect(ok({ all: [leaf('a', 'in', [1, 'x']), { not: leaf('b.c', 'exists') }] })).toBe(true);
    expect(ok(leaf('a', 'changed'))).toBe(true);
    expect(ok(leaf('a', 'changed', { from: 'x', to: 'y' }))).toBe(true);
    expect(ok(leaf('items[]', 'contains', 'x'))).toBe(true);
  });

  it.each([
    ['null', null],
    ['arreglo', []],
    ['all vacío', { all: [] }],
    ['all no lista', { all: 'x' }],
    ['clave extra', { all: [leaf('a', 'eq', 1)], any: [] }],
    ['op desconocida', { path: 'a', op: 'regex', value: 'x' }],
    ['ruta inválida', { path: 'a b', op: 'eq', value: 1 }],
    ['ruta con prototipo raro', { path: '$(x)', op: 'eq', value: 1 }],
    ['eq sin valor', { path: 'a', op: 'eq' }],
    ['eq con objeto', { path: 'a', op: 'eq', value: { x: 1 } }],
    ['in sin lista', { path: 'a', op: 'in', value: 'x' }],
    ['in vacío', { path: 'a', op: 'in', value: [] }],
    ['in con objeto', { path: 'a', op: 'in', value: [{ a: 1 }] }],
    [
      'in demasiado largo',
      { path: 'a', op: 'in', value: Array.from({ length: 101 }, (_, i) => i) },
    ],
    ['exists con texto', { path: 'a', op: 'exists', value: 'x' }],
    ['changed con texto', { path: 'a', op: 'changed', value: 'x' }],
    ['changed con clave extra', { path: 'a', op: 'changed', value: { zzz: 1 } }],
    ['hoja con clave extra', { path: 'a', op: 'eq', value: 1, extra: true }],
  ])('rechaza %s', (_name, value) => {
    expect(ok(value)).toBe(false);
  });

  it('limita la profundidad y la cantidad de nodos', () => {
    let deep: Condition = leaf('a', 'eq', 1);
    for (let i = 0; i < 5; i += 1) deep = { not: deep };
    expect(ok(deep)).toBe(false); // 6 niveles
    let fine: Condition = leaf('a', 'eq', 1);
    for (let i = 0; i < 4; i += 1) fine = { not: fine };
    expect(ok(fine)).toBe(true); // 5 niveles
    const wide = { any: Array.from({ length: 51 }, () => leaf('a', 'eq', 1)) };
    expect(ok(wide)).toBe(false);
    expect(ok({ any: Array.from({ length: 49 }, () => leaf('a', 'eq', 1)) })).toBe(true);
  });
});
