/** Claves cuyo valor nunca va al ledger (convención de bff-kit: `*_hash`, `*_encrypted`, `*secret*`, `password*`, `token*`). */
const SENSITIVE =
  /secret|passw|token|api[_-]?key|authorization|cookie|credential|[_-](?:hash|encrypted)$|^contacts?$/i;

const MAX_STRING = 500;
const MAX_ITEMS = 50;
const MAX_DEPTH = 8;

/** Copia acotada del contexto para el ledger: redacta claves sensibles y contactos, y recorta textos y listas. */
export function redactContext(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => redactContext(v, depth + 1));
    return value.length > MAX_ITEMS ? [...items, `[+${value.length - MAX_ITEMS}]`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SENSITIVE.test(key) ? '[redacted]' : redactContext(v, depth + 1);
  }
  return out;
}
