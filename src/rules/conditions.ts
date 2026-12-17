import { z } from 'zod';
import { deepEqual, getPath, PATH_PATTERN } from './paths.js';

export const CONDITION_OPS = [
  'eq',
  'neq',
  'in',
  'nin',
  'exists',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'changed',
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export interface LeafCondition {
  path: string;
  op: ConditionOp;
  value?: unknown;
}
export type Condition =
  { all: Condition[] } | { any: Condition[] } | { not: Condition } | LeafCondition;

/** Resultado de evaluar un nodo (se guarda en el ledger y se muestra en la vista previa). */
export interface ConditionTrace {
  kind: 'all' | 'any' | 'not' | 'leaf';
  matched: boolean;
  path?: string;
  op?: ConditionOp;
  expected?: unknown;
  actual?: unknown;
  children?: ConditionTrace[];
}

export const CONDITIONS_MAX_DEPTH = 5;
export const CONDITIONS_MAX_NODES = 50;
const IN_MAX = 100;

const scalar = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

const leafSchema = z
  .object({
    path: z.string().max(200).regex(PATH_PATTERN, 'ruta inválida'),
    op: z.enum(CONDITION_OPS),
    value: z.unknown().optional(),
  })
  .strict()
  .superRefine((leaf, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['value'] });
    if (leaf.op === 'exists') {
      if (leaf.value !== undefined && typeof leaf.value !== 'boolean')
        bad('exists admite true/false');
    } else if (leaf.op === 'changed') {
      if (leaf.value === undefined) return;
      const parsed = z
        .object({ from: scalar.optional(), to: scalar.optional() })
        .strict()
        .safeParse(leaf.value);
      if (!parsed.success) bad('changed admite {from?, to?}');
    } else if (leaf.op === 'in' || leaf.op === 'nin') {
      if (!Array.isArray(leaf.value) || leaf.value.length === 0 || leaf.value.length > IN_MAX) {
        bad(`${leaf.op} requiere una lista de 1 a ${IN_MAX} valores`);
      } else if (!leaf.value.every((v) => scalar.safeParse(v).success)) {
        bad('la lista admite sólo texto, número, booleano o null');
      }
    } else if (!scalar.safeParse(leaf.value).success || leaf.value === undefined) {
      bad(`${leaf.op} requiere un valor (texto, número, booleano o null)`);
    }
  });

/** Esquema de condiciones: árbol validado en forma, con tope de profundidad y de nodos. */
export const conditionSchema: z.ZodType<Condition> = z.unknown().superRefine((raw, ctx) => {
  let nodes = 0;
  const visit = (node: unknown, depth: number, path: (string | number)[]): void => {
    nodes += 1;
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message, path });
    if (depth > CONDITIONS_MAX_DEPTH) return fail(`profundidad máxima ${CONDITIONS_MAX_DEPTH}`);
    if (nodes > CONDITIONS_MAX_NODES) return fail(`máximo ${CONDITIONS_MAX_NODES} condiciones`);
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      return fail('condición inválida');
    }
    const keys = Object.keys(node);
    if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any')) {
      const children = (node as Record<string, unknown>)[keys[0]];
      if (!Array.isArray(children) || children.length === 0) {
        return fail(`${keys[0]} requiere una lista no vacía`);
      }
      children.forEach((c, i) => visit(c, depth + 1, [...path, keys[0] as string, i]));
    } else if (keys.length === 1 && keys[0] === 'not') {
      visit((node as { not: unknown }).not, depth + 1, [...path, 'not']);
    } else {
      const leaf = leafSchema.safeParse(node);
      if (!leaf.success) {
        for (const issue of leaf.error.issues) {
          ctx.addIssue({ code: 'custom', message: issue.message, path: [...path, ...issue.path] });
        }
      }
    }
  };
  visit(raw, 1, []);
}) as unknown as z.ZodType<Condition>;

const clip = (value: unknown): unknown =>
  typeof value === 'string' && value.length > 120
    ? `${value.slice(0, 120)}…`
    : typeof value === 'object' && value !== null
      ? JSON.stringify(value).slice(0, 120)
      : value;

const isScalar = (v: unknown): v is string | number | boolean | null =>
  v === null || ['string', 'number', 'boolean'].includes(typeof v);

const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const numeric = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
};

/** Orden entre dos fechas ISO; `undefined` si alguna no lo es. */
function compareDates(a: string, b: string): number | undefined {
  if (!ISO_DATE.test(a) || !ISO_DATE.test(b)) return undefined;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isNaN(ta) || Number.isNaN(tb) ? undefined : ta - tb;
}

/** Orden entre dos valores comparables (números, fechas ISO o texto); `undefined` si no lo son. */
function compare(a: unknown, b: unknown): number | undefined {
  if (typeof a === 'string' && typeof b === 'string') {
    const dates = compareDates(a, b);
    if (dates !== undefined) return dates;
    const na = numeric(a);
    const nb = numeric(b);
    if (na !== undefined && nb !== undefined) return na - nb;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const na = numeric(a);
  const nb = numeric(b);
  return na !== undefined && nb !== undefined ? na - nb : undefined;
}

const sameScalar = (a: unknown, b: unknown): boolean => deepEqual(a, b);

function inList(actual: unknown, list: unknown[]): boolean {
  return Array.isArray(actual)
    ? actual.some((a) => list.some((l) => sameScalar(a, l)))
    : list.some((l) => sameScalar(actual, l));
}

function changeOf(context: unknown, path: string): { before: unknown; after: unknown } | undefined {
  const changes = getPath(context, 'changes');
  if (typeof changes !== 'object' || changes === null) return undefined;
  const entry = Object.hasOwn(changes, path)
    ? (changes as Record<string, unknown>)[path]
    : getPath(changes, path);
  if (typeof entry !== 'object' || entry === null) return undefined;
  const { before, after } = entry as { before?: unknown; after?: unknown };
  return { before, after };
}

type Change = { before: unknown; after: unknown } | undefined;

function matchesChange(
  change: Change,
  want: { from?: unknown; to?: unknown } | undefined,
): boolean {
  if (!change || deepEqual(change.before, change.after)) return false;
  if (!want) return true;
  if (Object.hasOwn(want, 'from') && !sameScalar(change.before, want.from)) return false;
  return !(Object.hasOwn(want, 'to') && !sameScalar(change.after, want.to));
}

const defined = (v: unknown): boolean => v !== undefined;
const ordered = (actual: unknown, expected: unknown, test: (n: number) => boolean): boolean => {
  const order = isScalar(actual) ? compare(actual, expected) : undefined;
  return order !== undefined && test(order);
};

/** Cada operador recibe el valor actual (o el cambio, para `changed`) y el esperado. */
const OPERATORS: Record<ConditionOp, (actual: unknown, expected: unknown) => boolean> = {
  eq: (a, e) => defined(a) && sameScalar(a, e),
  neq: (a, e) => !(defined(a) && sameScalar(a, e)),
  in: (a, e) => defined(a) && inList(a, e as unknown[]),
  nin: (a, e) => !(defined(a) && inList(a, e as unknown[])),
  exists: (a, e) => (e === false ? a === undefined || a === null : a !== undefined && a !== null),
  gt: (a, e) => ordered(a, e, (n) => n > 0),
  gte: (a, e) => ordered(a, e, (n) => n >= 0),
  lt: (a, e) => ordered(a, e, (n) => n < 0),
  lte: (a, e) => ordered(a, e, (n) => n <= 0),
  contains: (a, e) =>
    typeof a === 'string'
      ? typeof e === 'string' && a.includes(e)
      : Array.isArray(a) && a.some((x) => sameScalar(x, e)),
  changed: (a, e) => matchesChange(a as Change, e as { from?: unknown; to?: unknown } | undefined),
};

function evalLeaf(leaf: LeafCondition, context: unknown): ConditionTrace {
  const actual = leaf.op === 'changed' ? changeOf(context, leaf.path) : getPath(context, leaf.path);
  const matched = OPERATORS[leaf.op](actual, leaf.value);
  return {
    kind: 'leaf',
    path: leaf.path,
    op: leaf.op,
    actual: clip(actual),
    ...(leaf.value === undefined ? {} : { expected: clip(leaf.value) }),
    matched,
  };
}

const isAll = (c: Condition): c is { all: Condition[] } => 'all' in c;
const isAny = (c: Condition): c is { any: Condition[] } => 'any' in c;
const isNot = (c: Condition): c is { not: Condition } => 'not' in c;

/**
 * Evalúa un árbol de condiciones sobre el contexto del evento. Función pura, sin código arbitrario ni regex:
 * sin condiciones el resultado es `matched: true`. Devuelve el rastro por nodo (qué se comparó y por qué).
 */
export function evaluateConditions(
  condition: Condition | null | undefined,
  context: unknown,
): ConditionTrace {
  if (!condition) return { kind: 'all', matched: true, children: [] };
  if (isAll(condition)) {
    const children = condition.all.map((c) => evaluateConditions(c, context));
    return { kind: 'all', matched: children.every((c) => c.matched), children };
  }
  if (isAny(condition)) {
    const children = condition.any.map((c) => evaluateConditions(c, context));
    return { kind: 'any', matched: children.some((c) => c.matched), children };
  }
  if (isNot(condition)) {
    const child = evaluateConditions(condition.not, context);
    return { kind: 'not', matched: !child.matched, children: [child] };
  }
  return evalLeaf(condition, context);
}
