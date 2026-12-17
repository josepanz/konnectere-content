import { Prisma } from '../generated/prisma/client.js';
import type { Condition } from '../rules/conditions.js';
import type {
  EmissionInput,
  EmissionRecord,
  NewRule,
  RulePatch,
  RuleRecord,
} from '../rules/rule.types.js';
import type { ChannelKey } from './content.repository.js';
import { channelFromDb, channelToDb, severityFromDb, severityToDb } from './prisma-mappers.js';

type RuleRow = Prisma.NotificationRuleGetPayload<object>;
type EmissionRow = Prisma.EventEmissionGetPayload<object>;

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
/** Columna Json opcional: `null` se guarda como NULL de la base (no como el JSON `null`). */
const nullableJson = (value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  value === null ? Prisma.DbNull : json(value);

export const toRule = (r: RuleRow): RuleRecord => ({
  id: r.id,
  eventKey: r.eventKey,
  name: r.name,
  description: r.description,
  active: r.active,
  priority: r.priority,
  conditions: (r.conditions as Condition | null) ?? null,
  recipients: (r.recipients ?? []) as RuleRecord['recipients'],
  excludeActor: r.excludeActor,
  excludeUserIds: r.excludeUserIds,
  channels: r.channels.map((c) => channelFromDb(c) as ChannelKey),
  templateOverrides: (r.templateOverrides as RuleRecord['templateOverrides']) ?? null,
  content: (r.content as RuleRecord['content']) ?? null,
  action: (r.action as RuleRecord['action']) ?? null,
  category: r.category,
  severity: r.severity ? severityFromDb(r.severity) : null,
  throttle: (r.throttle as RuleRecord['throttle']) ?? null,
  version: r.version,
  createdBy: r.createdBy,
  updatedBy: r.updatedBy,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** Columnas escribibles de una regla (alta o parche); omite las claves ausentes. */
export function ruleData(input: Partial<NewRule> | RulePatch) {
  const {
    conditions,
    recipients,
    channels,
    templateOverrides,
    content,
    action,
    severity,
    throttle,
    ...rest
  } = input as Partial<NewRule>;
  return {
    ...rest,
    ...(conditions === undefined ? {} : { conditions: nullableJson(conditions) }),
    ...(recipients === undefined ? {} : { recipients: json(recipients) }),
    ...(channels === undefined ? {} : { channels: channels.map(channelToDb) }),
    ...(templateOverrides === undefined
      ? {}
      : { templateOverrides: nullableJson(templateOverrides) }),
    ...(content === undefined ? {} : { content: nullableJson(content) }),
    ...(action === undefined ? {} : { action: nullableJson(action) }),
    ...(severity === undefined
      ? {}
      : { severity: severity === null ? null : severityToDb(severity) }),
    ...(throttle === undefined ? {} : { throttle: nullableJson(throttle) }),
  };
}

export const toEmission = (r: EmissionRow): EmissionRecord => ({
  id: r.id,
  source: r.source,
  eventKey: r.eventKey,
  idempotencyKey: r.idempotencyKey,
  actorId: r.actorId,
  resourceType: r.resourceType,
  resourceId: r.resourceId,
  context: (r.context ?? {}) as Record<string, unknown>,
  pendingInput: (r.pendingInput as EmissionInput | null) ?? null,
  occurredAt: r.occurredAt,
  receivedAt: r.receivedAt,
  updatedAt: r.updatedAt,
  status: r.status,
  rulesMatched: r.rulesMatched,
  recipients: r.recipients,
  deliveries: (r.deliveries ?? {}) as EmissionRecord['deliveries'],
  evaluation: (r.evaluation ?? []) as unknown as EmissionRecord['evaluation'],
  error: r.error,
  traceId: r.traceId,
});

export const jsonValue = json;
export const jsonOrNull = nullableJson;
