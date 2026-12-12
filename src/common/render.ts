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

/**
 * Quita `<...>` (equivale a `/<[^>]+>/g`) sin backtracking: un `<` sin `>` posterior deja el resto intacto y
 * termina el recorrido, así que el costo es lineal incluso con entradas como `<<<<...`.
 */
function stripTags(input: string): string {
  let out = '';
  let pos = 0;
  while (pos < input.length) {
    const open = input.indexOf('<', pos);
    if (open === -1) break;
    const close = input.indexOf('>', open + 1);
    if (close === -1) break;
    out += input.slice(pos, open);
    if (close === open + 1) {
      out += '<'; // `<>` no es una etiqueta
      pos = open + 1;
    } else {
      pos = close + 1;
    }
  }
  return out + input.slice(pos);
}

const BLOCK = /<(style|script)[\s\S]*?<\/\1>/gi;

/**
 * Quita los bloques `<style>` y `<script>` hasta que no cambie (un bloque anidado como `<scr<script></script>ipt>`
 * reaparece al quitar el interior). Tope de pasadas: lo que sobreviva lo elimina `stripTags` como etiqueta suelta.
 */
function removeBlocks(html: string): string {
  let current = html;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = current.replace(BLOCK, '');
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Entidades que `htmlToText` decodifica en una sola pasada (decodificar `&amp;` antes que el resto doble-decodifica). */
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** Texto plano aproximado de un HTML (para el fallback `text/plain`). */
export function htmlToText(html: string): string {
  return stripTags(
    removeBlocks(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n'),
  )
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
