/** Contexto de escape de un placeholder `{{clave}}`. */
export type RenderContext = 'html' | 'text' | 'subject';

export class TemplateRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateRenderError';
  }
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"'`]/g, (char) => HTML_ESCAPES[char] ?? char);
}

function lookup(data: Record<string, unknown>, path: string): unknown {
  let current: unknown = data;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  throw new TemplateRenderError('Los valores de plantilla deben ser string, number o boolean');
}

/**
 * Reemplaza `{{clave}}` (admite rutas `a.b`) escapando según el contexto:
 * - `html`: HTML-escape (previene XSS/inyección de markup);
 * - `subject`: prohíbe CR/LF en el valor Y en el resultado (previene inyección de cabeceras);
 * - `text`: sin escape.
 * Una clave ausente lanza `TemplateRenderError` (no se emiten correos a medias).
 */
export function renderTemplate(
  source: string,
  data: Record<string, unknown>,
  context: RenderContext,
): string {
  const missing = new Set<string>();
  const output = source.replace(PLACEHOLDER, (_match, path: string) => {
    const raw = lookup(data, path);
    if (raw === undefined || raw === null) {
      missing.add(path);
      return '';
    }
    const value = stringify(raw);
    if (context === 'subject') {
      if (/[\r\n]/.test(value)) {
        throw new TemplateRenderError(
          `El valor de "${path}" no puede contener saltos de línea en el asunto`,
        );
      }
      return value;
    }
    return context === 'html' ? escapeHtml(value) : value;
  });
  if (missing.size > 0) {
    throw new TemplateRenderError(`Faltan valores para: ${[...missing].join(', ')}`);
  }
  if (context === 'subject' && /[\r\n]/.test(output)) {
    throw new TemplateRenderError('El asunto no puede contener saltos de línea');
  }
  return output;
}

/** Texto plano aproximado de un HTML (para el fallback `text/plain`). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
