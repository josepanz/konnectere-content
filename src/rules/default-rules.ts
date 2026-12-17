import type { NewEvent } from '../repository/messaging.repository.js';
import type { NewRule } from './rule.types.js';

export interface DefaultEvent {
  event: Omit<NewEvent, 'createdBy'>;
  rules: Omit<NewRule, 'createdBy' | 'eventKey'>[];
}

const base = {
  active: true,
  priority: 100,
  conditions: null,
  excludeActor: true,
  excludeUserIds: [],
  channels: [],
  templateOverrides: null,
  description: null,
  category: null,
  severity: null,
  throttle: null,
};

/**
 * Eventos y reglas por defecto que reproducen avisos que los productores ya emitían a mano, para que nada se pierda
 * al migrar a `emit`. Se siembran UNA vez, cuando el evento se crea (al arrancar o cuando el productor lo declara):
 * si un operador borra o edita la regla después, no se vuelve a crear.
 */
export const DEFAULT_EVENTS: DefaultEvent[] = [
  {
    event: {
      key: 'crm.deal.assigned',
      name: 'Deal asignado',
      description: 'Se asignó un deal a una persona.',
      category: 'crm',
      severity: 'info',
      mandatory: false,
      defaultChannels: ['inbox'],
      templates: {},
      active: true,
      source: null,
      resourceType: 'deal',
      contextSchema: [
        { path: 'assignee.id', type: 'id', label: 'Persona asignada', sample: 'u-1001' },
        { path: 'deal.name', type: 'string', label: 'Nombre del deal', sample: 'Renovación Acme' },
      ],
    },
    rules: [
      {
        ...base,
        name: 'Avisar a quien recibe el deal',
        recipients: [{ type: 'context', path: 'assignee.id' }],
        content: {
          subject: 'Se te asignó un deal',
          text: 'Se te asignó un deal. Abrilo para ver el detalle.',
        },
        action: { label: 'Ver deal', urlTemplate: '/crm/deals/{{resource.id}}' },
      },
    ],
  },
];
