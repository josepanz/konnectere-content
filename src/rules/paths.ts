/** Ruta sobre el contexto: segmentos separados por `.`; un sufijo `[]` marca "lista de ids" (`assigneeIds[]`). */
export const PATH_PATTERN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\[\])?$/;

/** Quita el sufijo `[]`. */
export const normalizePath = (path: string): string =>
  path.endsWith('[]') ? path.slice(0, -2) : path;

/** Lee `a.b.0.c` sin atravesar el prototipo; `undefined` si algún tramo falta. */
export function getPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const part of normalizePath(path).split('.')) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Profundidad máxima de anidamiento de un valor JSON (los escalares valen 0). */
export function depthOf(value: unknown, limit = 64): number {
  if (typeof value !== 'object' || value === null) return 0;
  if (limit <= 0) return 1;
  let max = 0;
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    max = Math.max(max, depthOf(child, limit - 1));
  }
  return max + 1;
}

/** Igualdad estructural de valores JSON. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.hasOwn(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** Escribe `a.b.c` creando los objetos intermedios (sólo para armar contextos de ejemplo). */
export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = normalizePath(path).split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return;
    const next = current[part];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  const last = parts.at(-1);
  if (last && last !== '__proto__' && last !== 'constructor' && last !== 'prototype') {
    current[last] = value;
  }
}
