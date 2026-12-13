import { selectorProblem } from '../targeting/target.js';
import type { Selector, TargetType } from '../targeting/target.types.js';
import type { MessagingConfig } from '../config/messaging-config.js';

export interface CsvInvalidRow {
  /** Número de línea del archivo (la cabecera es la 1). */
  row: number;
  reason: string;
  values: Record<string, string>;
}

export interface CsvReport {
  type: TargetType;
  /** Filas de datos leídas (sin cabecera ni líneas vacías). */
  total: number;
  valid: number;
  duplicates: number;
  invalidCount: number;
  /** Primeras filas inválidas (tope de reporte `MAX_REPORTED`). */
  invalid: CsvInvalidRow[];
  selectors: Selector[];
}

export class CsvLimitError extends Error {}
export class CsvFormatError extends Error {}

export const MAX_REPORTED = 200;
const FIELD_MAX = 128;
const BOM = '\uFEFF';

interface CsvRow {
  line: number;
  cells: string[];
}

/** Estado del tokenizador CSV (RFC 4180 básico: comillas dobles, `""` escapado, saltos dentro de comillas). */
class CsvTokenizer {
  readonly rows: CsvRow[] = [];
  private cells: string[] = [];
  private cell = '';
  private quoted = false;
  private line = 1;
  private rowLine = 1;

  constructor(
    private readonly text: string,
    private readonly delimiter: string,
  ) {}

  run(): CsvRow[] {
    for (let i = 0; i < this.text.length; i += 1) i = this.consume(i);
    if (this.cell !== '' || this.cells.length > 0) this.endRow();
    return this.rows;
  }

  /** Procesa el carácter `i` y devuelve el índice del último carácter consumido. */
  private consume(i: number): number {
    const ch = this.text.charAt(i);
    if (this.quoted) return this.inQuotes(ch, i);
    if (ch === '"' && this.cell === '') this.quoted = true;
    else if (ch === this.delimiter) this.endCell();
    else if (ch === '\n' || ch === '\r') {
      const skip = ch === '\r' && this.text[i + 1] === '\n' ? 1 : 0;
      this.endRow();
      this.line += 1;
      this.rowLine = this.line;
      return i + skip;
    } else this.cell += ch;
    return i;
  }

  private inQuotes(ch: string, i: number): number {
    if (ch === '"' && this.text[i + 1] === '"') {
      this.cell += '"';
      return i + 1;
    }
    if (ch === '"') this.quoted = false;
    else {
      if (ch === '\n') this.line += 1;
      this.cell += ch;
    }
    return i;
  }

  private endCell(): void {
    this.cells.push(this.cell);
    this.cell = '';
  }

  private endRow(): void {
    this.endCell();
    if (this.cells.some((c) => c.trim() !== ''))
      this.rows.push({ line: this.rowLine, cells: this.cells });
    this.cells = [];
  }
}

export const parseCsv = (text: string, delimiter: string): CsvRow[] =>
  new CsvTokenizer(text, delimiter).run();

function detectDelimiter(text: string): string {
  const header = text.split(/\r?\n/, 1)[0] ?? '';
  return (header.match(/;/g)?.length ?? 0) > (header.match(/,/g)?.length ?? 0) ? ';' : ',';
}

type Columns = MessagingConfig['csv']['columns'];

function indexColumns(header: string[], columns: Columns): Partial<Record<keyof Columns, number>> {
  const norm = header.map((h) => h.trim().replace(BOM, '').toLowerCase());
  const index: Partial<Record<keyof Columns, number>> = {};
  for (const key of Object.keys(columns) as (keyof Columns)[]) {
    const at = norm.indexOf(columns[key].toLowerCase());
    if (at >= 0) index[key] = at;
  }
  return index;
}

function toSelector(
  type: TargetType,
  values: Partial<Record<keyof Columns, string>>,
): { selector?: Selector; reason?: string } {
  for (const value of Object.values(values)) {
    if (value.length > FIELD_MAX) return { reason: `valor de más de ${FIELD_MAX} caracteres` };
    if (/\p{Cc}/u.test(value)) return { reason: 'caracteres de control' };
  }
  const selector: Selector = {
    ...(values.user ? { user: values.user } : {}),
    ...(values.tenant ? { tenant: values.tenant } : {}),
    ...(values.group ? { group: values.group } : {}),
    ...(values.unit ? { unit: values.unit } : {}),
  };
  const problem = selectorProblem(type, selector);
  return problem ? { reason: problem } : { selector };
}

const keyOf = (s: Selector) => JSON.stringify([s.user, s.tenant, s.group, s.unit]);

/** Acumula filas válidas, duplicadas e inválidas (el reporte de inválidas se acota a `MAX_REPORTED`). */
class CsvCollector {
  readonly report: CsvReport;
  private readonly seen = new Set<string>();

  constructor(
    type: TargetType,
    total: number,
    private readonly header: string[],
  ) {
    this.report = {
      type,
      total,
      valid: 0,
      duplicates: 0,
      invalidCount: 0,
      invalid: [],
      selectors: [],
    };
  }

  accept(selector: Selector): void {
    const key = keyOf(selector);
    if (this.seen.has(key)) {
      this.report.duplicates += 1;
      return;
    }
    this.seen.add(key);
    this.report.selectors.push(selector);
    this.report.valid += 1;
  }

  reject(row: CsvRow, reason: string): void {
    this.report.invalidCount += 1;
    if (this.report.invalid.length >= MAX_REPORTED) return;
    const values = Object.fromEntries(
      this.header.map((h, i) => [h.trim(), (row.cells[i] ?? '').trim().slice(0, 64)]),
    );
    this.report.invalid.push({ row: row.line, reason, values });
  }
}

/** Valores de una fila para el tipo de destino (sólo cuentan las columnas relevantes: USER -> user; resto -> tenant/group/unit). */
function rowValues(
  row: CsvRow,
  index: Partial<Record<keyof Columns, number>>,
  type: TargetType,
): Partial<Record<keyof Columns, string>> {
  const values: Partial<Record<keyof Columns, string>> = {};
  for (const [key, at] of Object.entries(index) as [keyof Columns, number][]) {
    if ((key === 'user') !== (type === 'USER')) continue;
    const value = (row.cells[at] ?? '').trim();
    if (value) values[key] = value;
  }
  return values;
}

/**
 * Valida un CSV de destinatarios contra el tipo de destino. Las columnas se mapean con `BROADCAST_CSV_COLUMNS`.
 * Más filas que `maxRows`: `CsvLimitError` (se rechaza todo el archivo, no se trunca en silencio).
 */
export function validateCsv(
  text: string,
  type: Exclude<TargetType, 'ALL'>,
  columns: Columns,
  maxRows: number,
): CsvReport {
  const [header, ...data] = parseCsv(text, detectDelimiter(text));
  if (!header) throw new CsvFormatError('El CSV está vacío');
  const index = indexColumns(header.cells, columns);
  const needed = (type === 'USER' ? 'user' : type.toLowerCase()) as keyof Columns;
  if (index[needed] === undefined) {
    throw new CsvFormatError(`Falta la columna "${columns[needed]}" en la cabecera`);
  }
  if (data.length > maxRows) {
    throw new CsvLimitError(`El CSV tiene ${data.length} filas; el máximo es ${maxRows}`);
  }
  const collector = new CsvCollector(type, data.length, header.cells);
  for (const row of data) {
    const { selector, reason } = toSelector(type, rowValues(row, index, type));
    if (selector) collector.accept(selector);
    else collector.reject(row, reason ?? 'fila inválida');
  }
  return collector.report;
}
