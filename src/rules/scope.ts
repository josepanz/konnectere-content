import type { EmissionInput } from './rule.types.js';

/** Variables disponibles para condiciones, destinatarios, textos y acciones. */
export interface RuleScope {
  [key: string]: unknown;
}

/**
 * Alcance de una emisión: el contexto del productor más las variables reservadas `event`, `resource` y `actor`
 * (las reservadas pisan a las del contexto con el mismo nombre, para que `{{event.key}}` sea confiable).
 */
export function buildScope(
  event: { key: string; name: string },
  input: Pick<EmissionInput, 'actor' | 'resource' | 'context'>,
): RuleScope {
  return {
    ...input.context,
    event: { key: event.key, name: event.name },
    resource: { type: input.resource?.type ?? '', id: input.resource?.id ?? '' },
    actor: { id: input.actor?.id ?? '', display: input.actor?.display ?? input.actor?.id ?? '' },
  };
}
