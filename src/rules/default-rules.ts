import type { NewRule } from './rule.types.js';

export interface DefaultRule {
  eventKey: string;
  /** Marcador estable: identifica la regla por defecto aunque el operador la renombre. */
  seedKey: string;
  rule: Omit<NewRule, 'createdBy' | 'eventKey'>;
}

export const SEED_ACTOR = 'system:seed';

const base = {
  active: true,
  priority: 100,
  conditions: null,
  excludeActor: true,
  excludeUserIds: [],
  channels: [],
  templateOverrides: null,
  description: null,
  throttle: null,
  category: 'crm',
};

/**
 * Reglas por defecto que reproducen avisos que los productores ya emitían a mano, para que nada se pierda al migrar a
 * `emit`. Se siembran cuando el evento existe (al arrancar o cuando el productor lo declara o adopta) y todavía no
 * tiene esa regla; una regla sembrada que nadie editó (creada por el seed, versión 1) se actualiza a la definición
 * vigente, una que el operador editó no se toca.
 */
export const DEFAULT_RULES: DefaultRule[] = [
  {
    eventKey: 'crm.deal.assigned',
    seedKey: 'crm.deal.assigned:notify-assignee',
    rule: {
      ...base,
      name: 'Avisar a quien recibe el deal',
      severity: 'info',
      recipients: [{ type: 'context', path: 'assignee.id' }],
      content: { subject: 'Se te asignó un deal', text: '{{deal.name}}' },
      action: { label: 'Ver deal', urlTemplate: '/crm/deals/{{resource.id}}' },
    },
  },
  {
    eventKey: 'crm.activity.overdue',
    seedKey: 'crm.activity.overdue:notify-owner',
    rule: {
      ...base,
      name: 'Avisar al responsable de una actividad vencida',
      severity: 'warning',
      recipients: [{ type: 'context', path: 'owner.id' }],
      content: { subject: 'Actividad vencida', text: '{{activity.subject}}' },
      action: { label: 'Ver actividades', urlTemplate: '/crm/activities?overdue=true' },
    },
  },
];
