import { z } from 'zod';
import { SEVERITIES } from '../common/content-dto.js';
import { EVENT_KEY } from '../events/event.dto.js';
import { targetSchema } from '../targeting/target.js';
import { conditionSchema } from './conditions.js';
import { contextSchemaSchema } from './context-schema.js';
import { PATH_PATTERN } from './paths.js';

const channel = z.enum(['email', 'sms', 'push', 'inbox']);
const noControl = (v: string) => !/\p{Cc}/u.test(v);
const noLineBreaks = (value: string) => !/[\r\n]/.test(value);
const userId = z.string().min(1).max(128).refine(noControl, 'sin caracteres de control');
const templateKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, 'clave de plantilla inválida');
const path = z.string().max(200).regex(PATH_PATTERN, 'ruta inválida');
const permission = z.string().min(3).max(128).refine(noControl, 'sin caracteres de control');

export const recipientSpecSchema = (maxSelectors: number) =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('users'), userIds: z.array(userId).min(1).max(500) }).strict(),
    z
      .object({ type: z.literal('permission'), permissions: z.array(permission).min(1).max(20) })
      .strict(),
    z.object({ type: z.literal('context'), path }).strict(),
    z
      .object({
        type: z.literal('target'),
        target: targetSchema(maxSelectors),
        permission: permission.optional(),
      })
      .strict(),
  ]);

const content = z
  .object({
    subject: z
      .string()
      .min(1)
      .max(300)
      .refine(noLineBreaks, 'no puede contener saltos de línea')
      .optional(),
    text: z.string().min(1).max(5000).optional(),
  })
  .strict()
  .refine((c) => c.subject !== undefined || c.text !== undefined, 'indicar subject o text');

const action = z
  .object({
    label: z
      .string()
      .min(1)
      .max(40)
      .refine(noLineBreaks, 'no puede contener saltos de línea')
      .optional(),
    urlTemplate: z.string().min(1).max(2000).optional(),
    link: z.string().min(1).max(2000).optional(),
  })
  .strict()
  .refine((a) => !!a.label === !!a.urlTemplate, 'label y urlTemplate deben indicarse juntos');

const throttle = z
  .object({
    windowSeconds: z.number().int().min(1).max(2_592_000),
    key: z.enum(['recipient', 'recipient+resource']),
  })
  .strict();

function shape(limits: { specsMax: number; selectorsMax: number }) {
  return {
    name: z.string().min(1).max(120),
    description: z.string().max(500).nullable().optional(),
    active: z.boolean().optional(),
    priority: z.number().int().min(0).max(100_000).optional(),
    conditions: conditionSchema.nullable().optional(),
    recipients: z.array(recipientSpecSchema(limits.selectorsMax)).min(1).max(limits.specsMax),
    excludeActor: z.boolean().optional(),
    excludeUserIds: z.array(userId).max(200).optional(),
    channels: z.array(channel).max(4).nullable().optional(),
    templateOverrides: z.partialRecord(channel, templateKey).nullable().optional(),
    content: content.nullable().optional(),
    action: action.nullable().optional(),
    category: z.string().min(1).max(64).nullable().optional(),
    severity: z.enum(SEVERITIES).nullable().optional(),
    throttle: throttle.nullable().optional(),
  };
}

/** Esquemas de reglas con los topes de configuración (`RULE_RECIPIENT_SPECS_MAX`, `BROADCAST_CSV_MAX_ROWS`). */
export function ruleSchemas(limits: { specsMax: number; selectorsMax: number }) {
  const fields = shape(limits);
  const create = z.object({ eventKey: z.string().regex(EVENT_KEY), ...fields }).strict();
  const patch = z
    .object({ ...fields, version: z.number().int().positive().optional() })
    .partial()
    .strict();
  /** Borrador para la vista previa: igual que el alta (el `eventKey` puede venir fuera). */
  const draft = z.object({ eventKey: z.string().regex(EVENT_KEY).optional(), ...fields }).strict();
  return { create, patch, draft };
}
export type RuleCreateInput = z.output<ReturnType<typeof ruleSchemas>['create']>;
export type RulePatchInput = z.output<ReturnType<typeof ruleSchemas>['patch']>;
export type RuleDraftInput = z.output<ReturnType<typeof ruleSchemas>['draft']>;

const resource = z
  .object({ type: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), id: z.string().min(1).max(128) })
  .strict();
const actor = z.object({ id: userId, display: z.string().max(200).optional() }).strict();

/** Cuerpo de `POST /internal/events/emit`. */
export const emitSchema = z
  .object({
    eventKey: z.string().regex(EVENT_KEY),
    actor: actor.optional(),
    resource: resource.optional(),
    context: z.record(z.string(), z.unknown()).default({}),
    occurredAt: z.coerce.date().optional(),
    locale: z.string().min(2).max(10).optional(),
  })
  .strict();
export type EmitInput = z.output<typeof emitSchema>;

/** Contexto de ejemplo + actor/recurso para la vista previa y la prueba. */
export const sampleSchema = z
  .object({
    context: z.record(z.string(), z.unknown()).default({}),
    actor: actor.optional(),
    resource: resource.optional(),
    locale: z.string().min(2).max(10).optional(),
  })
  .strict();

export const previewSchema = (limits: { specsMax: number; selectorsMax: number }) =>
  z
    .object({
      ruleId: z.uuid().optional(),
      rule: ruleSchemas(limits).draft.optional(),
      eventKey: z.string().regex(EVENT_KEY).optional(),
      context: z.record(z.string(), z.unknown()).default({}),
      actor: actor.optional(),
      resource: resource.optional(),
      locale: z.string().min(2).max(10).optional(),
    })
    .strict()
    .refine((v) => (v.ruleId ? 1 : 0) + (v.rule ? 1 : 0) === 1, {
      message: 'indicar exactamente uno de `ruleId` o `rule`',
      path: ['ruleId'],
    });

export const toggleSchema = z.object({ active: z.boolean().optional() }).strict();

/** Cuerpo de `PUT /internal/events/definitions`. */
export const definitionsSchema = z
  .object({
    events: z
      .array(
        z
          .object({
            key: z.string().regex(EVENT_KEY),
            name: z.string().min(1).max(100),
            description: z.string().max(500).optional(),
            category: z.string().min(1).max(64).optional(),
            severity: z.enum(SEVERITIES).optional(),
            mandatory: z.boolean().optional(),
            defaultChannels: z.array(channel).min(1).max(4),
            contextSchema: contextSchemaSchema.optional(),
            resourceType: z
              .string()
              .regex(/^[A-Za-z0-9._-]{1,64}$/)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export type DefinitionsInput = z.output<typeof definitionsSchema>;

export const rulesQuerySchema = z.object({
  eventKey: z.string().regex(EVENT_KEY).optional(),
  source: z.string().min(1).max(64).optional(),
  active: z.stringbool().optional(),
});

export const emissionsQuerySchema = z.object({
  eventKey: z.string().regex(EVENT_KEY).optional(),
  source: z.string().min(1).max(64).optional(),
  status: z.enum(['QUEUED', 'PROCESSING', 'PROCESSED', 'PARTIAL', 'FAILED', 'NO_RULES']).optional(),
  resourceType: z.string().min(1).max(64).optional(),
  resourceId: z.string().min(1).max(128).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const knownUsersQuerySchema = z.object({
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const restoreDefaultsSchema = z
  .object({ eventKey: z.string().regex(EVENT_KEY).optional() })
  .strict();
