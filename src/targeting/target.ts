import { z } from 'zod';
import type { Selector, TargetSpec, TargetType, UserSelectorLike } from './target.types.js';

export const TARGET_TYPES = ['ALL', 'TENANT', 'GROUP', 'UNIT', 'USER'] as const;

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((v) => !/\p{Cc}/u.test(v), 'sin caracteres de control');

const selectorSchema = z
  .object({
    tenant: id.optional(),
    group: id.optional(),
    unit: id.optional(),
    user: id.optional(),
  })
  .strict();

/** Campo exigido por tipo: el selector debe traerlo (los demás atributos acotan, p. ej. unidad dentro de un tenant). */
const REQUIRED: Record<Exclude<TargetType, 'ALL'>, keyof Selector> = {
  TENANT: 'tenant',
  GROUP: 'group',
  UNIT: 'unit',
  USER: 'user',
};

/** Valida un selector contra el tipo de destino; devuelve el motivo o `null` si es válido. */
export function selectorProblem(type: TargetType, selector: Selector): string | null {
  if (type === 'ALL') return 'ALL no lleva selectores';
  const required = REQUIRED[type];
  if (!selector[required]) return `falta ${required}`;
  if (type === 'USER' && (selector.tenant || selector.group || selector.unit)) {
    return 'USER sólo admite user';
  }
  if (type === 'TENANT' && (selector.group || selector.unit)) return 'TENANT sólo admite tenant';
  if (type === 'GROUP' && selector.unit) return 'GROUP no admite unit';
  return null;
}

/** Esquema del destino con tope de selectores (`BROADCAST_CSV_MAX_ROWS`). */
export function targetSchema(maxSelectors: number) {
  return z
    .object({
      type: z.enum(TARGET_TYPES),
      selectors: z.array(selectorSchema).max(maxSelectors).default([]),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.type === 'ALL') {
        if (value.selectors.length > 0) {
          ctx.addIssue({ code: 'custom', message: 'ALL no lleva selectores', path: ['selectors'] });
        }
        return;
      }
      if (value.selectors.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'indicar al menos un selector',
          path: ['selectors'],
        });
      }
      value.selectors.forEach((selector, index) => {
        const problem = selectorProblem(value.type, selector);
        if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['selectors', index] });
      });
    })
    .transform((value): TargetSpec => ({ type: value.type, selectors: value.selectors }));
}

/** ¿El usuario (sus atributos conocidos) cae dentro del destino? */
export function matchesTarget(target: TargetSpec, user: UserSelectorLike): boolean {
  if (target.type === 'ALL') return true;
  return target.selectors.some((s) => {
    if (s.user) return s.user === user.userId;
    return (
      (!s.tenant || s.tenant === user.tenantId) &&
      (!s.group || s.group === user.groupId) &&
      (!s.unit || s.unit === user.unitId)
    );
  });
}

export const hasTarget = (target: TargetSpec | undefined, permission: string | null | undefined) =>
  !!target || !!permission;
