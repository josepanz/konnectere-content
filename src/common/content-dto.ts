import { z } from 'zod';
import type { AppConfig } from '../config/app-config.js';
import type { ContentFields } from '../repository/messaging.repository.js';
import { IMAGE_KEY } from '../storage/image-storage.js';
import { targetSchema } from '../targeting/target.js';
import type { TargetSpec } from '../targeting/target.types.js';
import { actionFields } from './url.js';

const noLineBreaks = (value: string) => !/[\r\n]/.test(value);

/** Fecha ISO 8601 con zona (`2026-12-20T15:00:00Z`) convertida a `Date`. */
export const isoDate = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

export const SEVERITIES = ['info', 'success', 'warning', 'error'] as const;

/** Campos de contenido comunes a broadcasts y anuncios (la política de URL sale de la configuración). */
export function contentShape(config: AppConfig) {
  return {
    title: z.string().min(1).max(200).refine(noLineBreaks, 'no puede contener saltos de línea'),
    body: z.string().min(1).max(5000),
    severity: z.enum(SEVERITIES),
    ...actionFields(config.messaging.actionUrlAllowedHosts),
    imageKey: z.string().regex(IMAGE_KEY, 'imageKey inválida').nullable().optional(),
    target: targetSchema(config.messaging.csv.maxRows).optional(),
    permission: z.string().min(3).max(128).nullable().optional(),
    expireAt: isoDate.nullable().optional(),
  };
}

type Loose = {
  title: string;
  body: string;
  severity?: ContentFields['severity'] | undefined;
  link?: string | null | undefined;
  actionLabel?: string | null | undefined;
  actionUrl?: string | null | undefined;
  imageKey?: string | null | undefined;
  target?: TargetSpec | undefined;
  permission?: string | null | undefined;
  expireAt?: Date | null | undefined;
};

/** Contenido para alta: sin destino explícito ni permiso se rechaza antes (nunca se asume ALL). */
export function toContentFields(input: Loose): ContentFields {
  const target: TargetSpec = input.target ?? { type: 'ALL', selectors: [] };
  return {
    title: input.title,
    body: input.body,
    severity: input.severity ?? 'info',
    link: input.link ?? null,
    actionLabel: input.actionLabel ?? null,
    actionUrl: input.actionUrl ?? null,
    imageKey: input.imageKey ?? null,
    targetType: target.type,
    selectors: target.selectors,
    permission: input.permission ?? null,
    expireAt: input.expireAt ?? null,
  };
}

/** Parche de contenido: sólo las claves presentes; `target` reemplaza tipo y selectores a la vez. */
export function toContentPatch(input: Partial<Loose>): Partial<ContentFields> {
  const { target, ...rest } = input;
  const patch: Partial<ContentFields> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
  }
  if (target) {
    patch.targetType = target.type;
    patch.selectors = target.selectors;
  }
  return patch;
}

/** Cada alta debe indicar a quién va: `target` o `permission` (o ambos: intersección). */
export function checkDestination(
  value: { target?: unknown; permission?: unknown },
  add: (message: string, path: string) => void,
): void {
  if (!value.target && !value.permission) {
    add('indicar `target` (p. ej. {"type":"ALL"}) o `permission`', 'target');
  }
}
