import { z } from 'zod';
import { checkDestination, contentShape, isoDate } from '../common/content-dto.js';
import { checkActionPair } from '../common/url.js';
import type { AppConfig } from '../config/app-config.js';

const version = z.number().int().positive();

export function announcementSchemas(config: AppConfig) {
  const shape = contentShape(config);
  const { maxDailyCap, defaultDailyCap } = config.messaging.announcements;
  const priority = z.number().int().min(0).max(100);
  const dailyCap = z.number().int().min(1).max(maxDailyCap);

  const create = z
    .object({
      ...shape,
      severity: shape.severity.optional(),
      priority: priority.default(0),
      dailyCap: dailyCap.default(defaultDailyCap),
      publishAt: isoDate.nullable().optional(),
    })
    .strict()
    .superRefine((v, ctx) => {
      const add = (message: string, path: string) =>
        ctx.addIssue({ code: 'custom', message, path: [path] });
      checkDestination(v, add);
      checkActionPair(v, add);
      if (v.expireAt && v.publishAt && v.expireAt <= v.publishAt) {
        add('expireAt debe ser posterior a publishAt', 'expireAt');
      }
    });

  const patch = z
    .object({
      version: version.optional(),
      title: shape.title.optional(),
      body: shape.body.optional(),
      severity: shape.severity.optional(),
      link: shape.link,
      actionLabel: shape.actionLabel,
      actionUrl: shape.actionUrl,
      imageKey: shape.imageKey,
      target: shape.target,
      permission: shape.permission,
      expireAt: shape.expireAt,
      priority: priority.optional(),
      dailyCap: dailyCap.optional(),
      publishAt: isoDate.nullable().optional(),
    })
    .strict();

  const toggle = z.object({ version: version.optional() }).strict();
  const list = z.object({
    active: z.stringbool().optional(),
    deleted: z.stringbool().optional(),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  });
  return { create, patch, toggle, list };
}

export type AnnouncementSchemas = ReturnType<typeof announcementSchemas>;
export type CreateAnnouncementInput = z.output<AnnouncementSchemas['create']>;
export type PatchAnnouncementInput = z.output<AnnouncementSchemas['patch']>;
