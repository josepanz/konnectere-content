import { z } from 'zod';
import { SEVERITIES } from '../common/content-dto.js';
import { contextSchemaSchema } from '../rules/context-schema.js';

const channel = z.enum(['email', 'sms', 'push', 'inbox']);
const templateKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, 'clave de plantilla inválida');
const version = z.number().int().positive();

export const EVENT_KEY = /^[a-z0-9][a-z0-9.-]{0,99}$/;

const templates = z
  .partialRecord(channel, templateKey)
  .refine((v) => Object.keys(v).length <= 4, 'canales desconocidos');

export const eventCreate = z
  .object({
    key: z.string().regex(EVENT_KEY, 'clave en minúsculas, números, puntos y guiones'),
    name: z.string().min(1).max(100),
    description: z.string().max(500).default(''),
    category: z.string().min(1).max(64).default('system'),
    severity: z.enum(SEVERITIES).default('info'),
    mandatory: z.boolean().default(false),
    defaultChannels: z.array(channel).min(1).max(4),
    templates: templates.default({}),
    contextSchema: contextSchemaSchema.default([]),
    resourceType: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .nullable()
      .optional(),
    active: z.boolean().default(true),
  })
  .strict();

export const eventPatch = z
  .object({
    version: version.optional(),
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    category: z.string().min(1).max(64).optional(),
    severity: z.enum(SEVERITIES).optional(),
    mandatory: z.boolean().optional(),
    defaultChannels: z.array(channel).min(1).max(4).optional(),
    templates: templates.optional(),
    contextSchema: contextSchemaSchema.optional(),
    resourceType: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .nullable()
      .optional(),
    active: z.boolean().optional(),
  })
  .strict();

/** Cuerpo de `POST /internal/notify-user/event`. */
export const notifyEventSchema = z
  .object({
    eventKey: z.string().regex(EVENT_KEY),
    userId: z.string().min(1).max(128),
    /** Datos de contacto sólo para canales que los necesitan (email, sms). */
    contact: z
      .object({ email: z.email().optional(), phone: z.string().min(6).max(32).optional() })
      .strict()
      .optional(),
    locale: z.string().min(2).max(10).optional(),
    brandId: z.string().min(1).max(64).optional(),
    templateData: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type NotifyEventInput = z.output<typeof notifyEventSchema>;

export const preferencesSchema = z
  .object({
    preferences: z
      .array(
        z.object({ eventKey: z.string().regex(EVENT_KEY), channel, enabled: z.boolean() }).strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export const deviceSeenSchema = z
  .object({
    userId: z.string().min(1).max(128),
    /** Huella del dispositivo calculada por quien la dispara (se guarda sólo su hash con pepper). */
    fingerprint: z.string().min(16).max(512),
    label: z.string().min(1).max(100).optional(),
    ip: z.string().min(3).max(45).optional(),
    contact: z
      .object({ email: z.email().optional(), phone: z.string().min(6).max(32).optional() })
      .strict()
      .optional(),
    locale: z.string().min(2).max(10).optional(),
  })
  .strict();
export type DeviceSeenInput = z.output<typeof deviceSeenSchema>;

export const attributesSchema = z
  .object({
    users: z
      .array(
        z
          .object({
            userId: z.string().min(1).max(128),
            tenantId: z.string().min(1).max(128).nullable().optional(),
            groupId: z.string().min(1).max(128).nullable().optional(),
            unitId: z.string().min(1).max(128).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(1000),
  })
  .strict();

const topic = z.string().regex(/^[a-zA-Z0-9\-_.~%]{1,900}$/, 'tópico inválido');
export const topicSendSchema = z
  .object({
    topic,
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(2000),
    link: z.string().max(2000).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export const topicMembersSchema = z
  .object({ topic, userIds: z.array(z.string().min(1).max(128)).min(1).max(1000) })
  .strict();

export const smsStatusWebhook = z
  .object({ providerMessageId: z.string().min(1).max(200), status: z.string().min(1).max(64) })
  .strict();

export const eventVersion = version;
