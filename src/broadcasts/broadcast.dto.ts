import { z } from 'zod';
import { contentShape, checkDestination, isoDate } from '../common/content-dto.js';
import { checkActionPair } from '../common/url.js';
import type { AppConfig } from '../config/app-config.js';

const version = z.number().int().positive();

export function broadcastSchemas(config: AppConfig) {
  const shape = contentShape(config);
  const category = z.string().min(1).max(64);
  const publishAt = isoDate;

  const create = z
    .object({
      ...shape,
      severity: shape.severity.optional(),
      category: category.optional(),
      publishAt: publishAt.optional(),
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
      category: category.optional(),
      publishAt: publishAt.optional(),
    })
    .strict();

  const toggle = z.object({ version: version.optional() }).strict();

  const list = z.object({
    status: z.enum(['SCHEDULED', 'SENDING', 'SENT', 'FAILED']).optional(),
    active: z.stringbool().optional(),
    q: z.string().min(1).max(100).optional(),
    deleted: z.stringbool().optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  });

  const preview = z
    .object({ target: shape.target, permission: shape.permission })
    .strict()
    .superRefine((v, ctx) =>
      checkDestination(v, (message, path) =>
        ctx.addIssue({ code: 'custom', message, path: [path] }),
      ),
    );

  const csvQuery = z.object({ type: z.enum(['TENANT', 'GROUP', 'UNIT', 'USER']) });
  const uploadUrl = z
    .object({ contentType: z.string().min(3).max(100), size: z.number().int().positive() })
    .strict();

  return { create, patch, toggle, list, preview, csvQuery, uploadUrl };
}

export type BroadcastSchemas = ReturnType<typeof broadcastSchemas>;
export type CreateBroadcastInput = z.output<BroadcastSchemas['create']>;
export type PatchBroadcastInput = z.output<BroadcastSchemas['patch']>;
