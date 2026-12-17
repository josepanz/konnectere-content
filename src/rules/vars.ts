import { escapeHtml } from '../common/render.js';
import { getPath } from './paths.js';

/** Cómo se escapa cada valor sustituido: HTML (cuerpo de email), texto, asunto/título (una línea) o URL. */
export type VarContext = 'html' | 'text' | 'line' | 'url';

export interface RenderedVars {
  output: string;
  /** Rutas sin valor (se sustituyen por vacío). */
  missing: string[];
  /** Rutas cuyo valor no es un escalar ni una lista de escalares (se sustituyen por vacío). */
  invalid: string[];
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+(?:\[\])?)\s*\}\}/g;
const MAX_VALUE = 2000;

function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** Texto de un valor: escalar, o lista de escalares unida por coma; `undefined` si no es representable. */
export function valueText(value: unknown): string | undefined {
  const direct = scalarText(value);
  if (direct !== undefined) return direct;
  if (Array.isArray(value)) {
    const parts = value.map(scalarText);
    return parts.every((p) => p !== undefined) ? (parts as string[]).join(', ') : undefined;
  }
  return undefined;
}

function escapeFor(value: string, context: VarContext): string {
  const clipped = value.length > MAX_VALUE ? value.slice(0, MAX_VALUE) : value;
  switch (context) {
    case 'html':
      return escapeHtml(clipped);
    case 'url':
      return encodeURIComponent(clipped);
    case 'line':
      return clipped.replace(/[\r\n\p{Zl}\p{Zp}]+/gu, ' ');
    case 'text':
      return clipped;
  }
}

/**
 * Sustituye `{{ruta}}` con valores del alcance, escapados según el canal. Plantillas sin lógica: sólo sustitución.
 * Un valor faltante se reemplaza por vacío y se informa (nunca lanza): el aviso sale igual.
 */
export function renderVars(source: string, scope: unknown, context: VarContext): RenderedVars {
  const missing = new Set<string>();
  const invalid = new Set<string>();
  const output = source.replace(PLACEHOLDER, (_match, path: string) => {
    const raw = getPath(scope, path);
    if (raw === undefined || raw === null) {
      missing.add(path);
      return '';
    }
    const text = valueText(raw);
    if (text === undefined) {
      invalid.add(path);
      return '';
    }
    return escapeFor(text, context);
  });
  return { output, missing: [...missing], invalid: [...invalid] };
}

/** Variables `{{...}}` que usa un texto (para validar contra el contextSchema). */
export function placeholdersOf(source: string): string[] {
  return [...new Set([...source.matchAll(PLACEHOLDER)].map((m) => m[1] as string))];
}

/** HTML de un cuerpo de texto: valores escapados y saltos de línea como `<br>`. */
export function renderHtmlBody(source: string, scope: unknown): RenderedVars {
  const rendered = renderVars(source, scope, 'html');
  return { ...rendered, output: rendered.output.replace(/\r?\n/g, '<br>') };
}
