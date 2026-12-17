import type { ChannelKey, SeverityKey } from '../repository/content.repository.js';
import type { TargetSpec } from '../repository/messaging.repository.js';
import type { Condition, ConditionTrace } from './conditions.js';

export const CONTEXT_FIELD_TYPES = ['string', 'number', 'boolean', 'date', 'id', 'id[]'] as const;
export type ContextFieldType = (typeof CONTEXT_FIELD_TYPES)[number];

/** Campo que un evento declara en su contexto (alimenta la UI y valida las rutas de las reglas). */
export interface ContextField {
  path: string;
  type: ContextFieldType;
  label: string;
  sample?: unknown;
}

export type RecipientSpec =
  | { type: 'users'; userIds: string[] }
  | { type: 'permission'; permissions: string[] }
  | { type: 'context'; path: string }
  | { type: 'target'; target: TargetSpec; permission?: string };
export type RecipientSpecType = RecipientSpec['type'];

export interface RuleContent {
  subject?: string;
  text?: string;
}
export interface RuleAction {
  label?: string;
  urlTemplate?: string;
  link?: string;
}
export interface RuleThrottle {
  windowSeconds: number;
  key: 'recipient' | 'recipient+resource';
}

export interface RuleRecord {
  id: string;
  eventKey: string;
  name: string;
  description: string | null;
  active: boolean;
  priority: number;
  conditions: Condition | null;
  recipients: RecipientSpec[];
  excludeActor: boolean;
  excludeUserIds: string[];
  /** Vacío = canales por defecto del evento. */
  channels: ChannelKey[];
  templateOverrides: Partial<Record<ChannelKey, string>> | null;
  content: RuleContent | null;
  action: RuleAction | null;
  category: string | null;
  severity: SeverityKey | null;
  throttle: RuleThrottle | null;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}
export type NewRule = Omit<RuleRecord, 'id' | 'version' | 'createdAt' | 'updatedAt' | 'updatedBy'>;
export type RulePatch = Partial<Omit<NewRule, 'createdBy'>>;

export type EmissionStatus =
  'QUEUED' | 'PROCESSING' | 'PROCESSED' | 'PARTIAL' | 'FAILED' | 'NO_RULES';

/** Entrada completa de una emisión (se conserva mientras está en cola o procesándose). */
export interface EmissionInput {
  actor?: { id: string; display?: string };
  resource?: { type: string; id: string };
  context: Record<string, unknown>;
  occurredAt: string;
  locale?: string;
}

export interface ChannelCounts {
  sent: number;
  skipped: number;
  failed: number;
}
export type Deliveries = Partial<Record<ChannelKey, ChannelCounts>>;

export interface RuleEvaluation {
  ruleId: string;
  ruleName: string;
  matched: boolean;
  conditionTrace: ConditionTrace;
  recipients: { count: number; bySpec: { type: RecipientSpecType; count: number }[] };
  deliveries: Deliveries;
  /** Motivos de las entregas omitidas: `preference_disabled`, `throttled`, `no_contact`, ... -> cantidad. */
  skipReasons: Record<string, number>;
  warnings: string[];
  error?: string;
}

export interface EmissionRecord {
  id: string;
  source: string;
  eventKey: string;
  idempotencyKey: string;
  actorId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  context: Record<string, unknown>;
  pendingInput: EmissionInput | null;
  occurredAt: Date;
  receivedAt: Date;
  updatedAt: Date;
  status: EmissionStatus;
  rulesMatched: number;
  recipients: number;
  deliveries: Deliveries;
  evaluation: RuleEvaluation[];
  error: string | null;
  traceId: string | null;
}
export type NewEmission = Pick<
  EmissionRecord,
  | 'source'
  | 'eventKey'
  | 'idempotencyKey'
  | 'actorId'
  | 'resourceType'
  | 'resourceId'
  | 'context'
  | 'pendingInput'
  | 'occurredAt'
  | 'traceId'
> & { status: EmissionStatus };
export interface EmissionResult {
  status: Exclude<EmissionStatus, 'QUEUED' | 'PROCESSING'>;
  rulesMatched: number;
  recipients: number;
  deliveries: Deliveries;
  evaluation: RuleEvaluation[];
  error?: string | null;
}
export interface EmissionFilter {
  eventKey?: string;
  source?: string;
  status?: EmissionStatus;
  resourceType?: string;
  resourceId?: string;
  from?: Date;
  to?: Date;
  /** Cursor `(receivedAt, id)` de la última fila de la página anterior. */
  cursor?: { createdAt: Date; id: string };
  limit: number;
}
