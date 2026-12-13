import { describe, expect, it } from 'vitest';
import { isSafeActionUrl } from './url.js';

const HOSTS = ['app.example.test'];

describe('isSafeActionUrl', () => {
  it.each(['/inbox', '/a/b?x=1#h', '/'])('acepta la ruta relativa %s', (url) => {
    expect(isSafeActionUrl(url, HOSTS)).toBe(true);
  });
  it('acepta https a un host permitido (sin distinguir mayúsculas)', () => {
    expect(isSafeActionUrl('https://app.example.test/x', HOSTS)).toBe(true);
    expect(isSafeActionUrl('https://APP.example.test/x', HOSTS)).toBe(true);
  });
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html;base64,AAAA',
    'vbscript:x',
    '//evil.example.test/x',
    '/\\evil.example.test',
    'https://evil.example.test/x',
    'http://app.example.test/x',
    'https://user:pw@app.example.test/x',
    '/ruta con espacio',
    '/x\n/y',
    'relativa/sin/barra',
    '',
  ])('rechaza %j', (url) => {
    expect(isSafeActionUrl(url, HOSTS)).toBe(false);
  });
  it('sin hosts permitidos sólo admite rutas relativas y limita el largo', () => {
    expect(isSafeActionUrl('https://app.example.test/x', [])).toBe(false);
    expect(isSafeActionUrl(`/${'a'.repeat(2000)}`, [])).toBe(false);
  });
});
