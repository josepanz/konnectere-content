import { describe, expect, it } from 'vitest';
import { CsvFormatError, CsvLimitError, parseCsv, validateCsv } from './csv.js';

const COLUMNS = { user: 'userId', tenant: 'tenant', group: 'group', unit: 'unit' };

describe('parseCsv', () => {
  it('maneja comillas, comas internas, comillas escapadas, CRLF y líneas vacías', () => {
    const rows = parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n\r\nz,\n', ',');
    expect(rows.map((r) => r.cells)).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"'],
      ['z', ''],
    ]);
    expect(rows[1]?.line).toBe(2);
    expect(rows[2]?.line).toBe(4);
  });
  it('cuenta las líneas dentro de un campo entre comillas', () => {
    const rows = parseCsv('a\n"x\ny"\nz', ',');
    expect(rows.map((r) => r.line)).toEqual([1, 2, 4]);
  });
});

describe('validateCsv', () => {
  it('USER: lee userId, deduplica e informa las filas inválidas con su línea', () => {
    const csv = 'userId,nota\nu1,a\nu2,b\nu1,dup\n,vacío\n' + `${'x'.repeat(129)},largo\n`;
    const r = validateCsv(csv, 'USER', COLUMNS, 5000);
    expect(r).toMatchObject({ total: 5, valid: 2, duplicates: 1, invalidCount: 2, type: 'USER' });
    expect(r.selectors).toEqual([{ user: 'u1' }, { user: 'u2' }]);
    expect(r.invalid.map((i) => [i.row, i.reason])).toEqual([
      [5, 'falta user'],
      [6, 'valor de más de 128 caracteres'],
    ]);
  });
  it('UNIT: pares tenant,unit con separador ; y cabecera con mayúsculas y BOM', () => {
    const csv = '﻿Tenant;UNIT\nt1;u1\nt1;u2\nt2;\n';
    const r = validateCsv(csv, 'UNIT', COLUMNS, 5000);
    expect(r.selectors).toEqual([
      { tenant: 't1', unit: 'u1' },
      { tenant: 't1', unit: 'u2' },
    ]);
    expect(r.invalid).toHaveLength(1);
    expect(r.invalid[0]?.reason).toBe('falta unit');
  });
  it('respeta el mapeo de columnas configurable', () => {
    const cols = { ...COLUMNS, user: 'email_id' };
    const r = validateCsv('email_id\nz9\n', 'USER', cols, 10);
    expect(r.selectors).toEqual([{ user: 'z9' }]);
  });
  it('rechaza sin la columna requerida, vacío y por encima del límite', () => {
    expect(() => validateCsv('foo\n1\n', 'USER', COLUMNS, 10)).toThrow(CsvFormatError);
    expect(() => validateCsv('', 'USER', COLUMNS, 10)).toThrow(CsvFormatError);
    expect(() => validateCsv('userId\na\nb\nc\n', 'USER', COLUMNS, 2)).toThrow(CsvLimitError);
  });
  it('acota el reporte de inválidas pero cuenta todas', () => {
    const rows = Array.from({ length: 250 }, () => ',x').join('\n');
    const r = validateCsv(`userId,n\n${rows}\n`, 'USER', COLUMNS, 5000);
    expect(r.invalidCount).toBe(250);
    expect(r.invalid).toHaveLength(200);
  });
});
