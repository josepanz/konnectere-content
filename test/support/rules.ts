import type { EventRecord, NewEvent } from '../../src/repository/messaging.repository.js';
import type { NewRule, RuleRecord } from '../../src/rules/rule.types.js';
import type { buildServices } from './services.js';

type Services = ReturnType<typeof buildServices>;

/** Regla de prueba con valores por defecto sensatos (inbox, contexto `assignee.id`, texto inline). */
export function ruleInput(over: Partial<NewRule> = {}): NewRule {
  return {
    eventKey: 'crm.deal.assigned',
    name: 'Regla de prueba',
    description: null,
    active: true,
    priority: 100,
    conditions: null,
    recipients: [{ type: 'context', path: 'assignee.id' }],
    excludeActor: true,
    excludeUserIds: [],
    channels: [],
    templateOverrides: null,
    content: { subject: 'Deal {{deal.name}}', text: 'Te asignaron {{deal.name}}' },
    action: null,
    category: null,
    severity: null,
    throttle: null,
    createdBy: 'tester',
    ...over,
  };
}

export async function addEvent(s: Services, over: Partial<NewEvent> = {}): Promise<EventRecord> {
  const event = await s.messaging.createEvent({
    key: 'crm.deal.assigned',
    name: 'Deal asignado',
    description: '',
    category: 'crm',
    severity: 'info',
    mandatory: false,
    defaultChannels: ['inbox'],
    templates: {},
    active: true,
    source: 'crm',
    contextSchema: [],
    resourceType: 'deal',
    createdBy: 'tester',
    ...over,
  });
  if (!event) throw new Error('evento duplicado en el test');
  return event;
}

export const addRule = (s: Services, over: Partial<NewRule> = {}): Promise<RuleRecord> =>
  s.messaging.createRule(ruleInput(over));

/** Usuarios conocidos con permisos y atributos jerárquicos. */
export async function addUsers(
  s: Services,
  users: { id: string; permissions?: string[]; tenant?: string; group?: string; unit?: string }[],
): Promise<void> {
  for (const u of users) await s.repo.touchUser(u.id, u.permissions ?? []);
  await s.repo.setUserAttributes(
    users.map((u) => ({
      userId: u.id,
      ...(u.tenant ? { tenantId: u.tenant } : {}),
      ...(u.group ? { groupId: u.group } : {}),
      ...(u.unit ? { unitId: u.unit } : {}),
    })),
  );
}
