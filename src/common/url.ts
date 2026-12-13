import { z } from 'zod';

/** Espacios, caracteres de control (<= 0x20, 0x7f) y barras invertidas. */
const hasForbidden = (value: string): boolean =>
  [...value].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f || c === '\\');

/**
 * Enlace de acción seguro: una ruta relativa al origen (`/algo`, nunca `//host`) o una URL `https:` cuyo host esté en
 * la lista permitida. Rechaza `javascript:`, `data:`, `//host`, barras invertidas y caracteres de control.
 */
export function isSafeActionUrl(raw: string, allowedHosts: readonly string[]): boolean {
  if (raw.length === 0 || raw.length > 2000 || hasForbidden(raw)) return false;
  if (raw.startsWith('/')) return !raw.startsWith('//');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  return allowedHosts.includes(url.hostname.toLowerCase());
}

/** Campo zod de URL de acción/enlace con la política de hosts configurada. */
export const safeUrl = (allowedHosts: readonly string[]) =>
  z
    .string()
    .max(2000)
    .refine((v) => isSafeActionUrl(v, allowedHosts), {
      message: 'URL no permitida: usar una ruta relativa (/ruta) o https a un host permitido',
    });

const noLineBreaks = (value: string) => !/[\r\n]/.test(value);

/** Campos de enlace comunes: `link`, `actionLabel` y `actionUrl` (la etiqueta y la URL van juntas). */
export function actionFields(allowedHosts: readonly string[]) {
  return {
    link: safeUrl(allowedHosts).nullable().optional(),
    actionLabel: z
      .string()
      .min(1)
      .max(40)
      .refine(noLineBreaks, 'no puede contener saltos de línea')
      .nullable()
      .optional(),
    actionUrl: safeUrl(allowedHosts).nullable().optional(),
  };
}

/** `actionLabel` y `actionUrl` deben venir juntos. */
export function checkActionPair(
  value: { actionLabel?: string | null | undefined; actionUrl?: string | null | undefined },
  add: (message: string, path: string) => void,
): void {
  if (!!value.actionLabel !== !!value.actionUrl) {
    add('`actionLabel` y `actionUrl` deben indicarse juntos', 'actionUrl');
  }
}
