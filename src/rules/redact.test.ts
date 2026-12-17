import { describe, expect, it } from 'vitest';
import { depthOf, deepEqual, getPath, setPath } from './paths.js';
import { redactContext } from './redact.js';

describe('redactContext', () => {
  it('redacta claves sensibles y contactos, y conserva el resto', () => {
    expect(
      redactContext({
        password: 'x',
        apiKey: 'k',
        access_token: 't',
        client_secret: 's',
        pin_hash: 'h',
        card_encrypted: 'e',
        contact: { email: 'a@b.c' },
        contacts: { u1: { phone: '1' } },
        deal: { name: 'Acme', authorization: 'Bearer x' },
      }),
    ).toEqual({
      password: '[redacted]',
      apiKey: '[redacted]',
      access_token: '[redacted]',
      client_secret: '[redacted]',
      pin_hash: '[redacted]',
      card_encrypted: '[redacted]',
      contact: '[redacted]',
      contacts: '[redacted]',
      deal: { name: 'Acme', authorization: '[redacted]' },
    });
  });
  it('recorta textos, listas y profundidad', () => {
    const out = redactContext({
      s: 'x'.repeat(900),
      l: Array.from({ length: 80 }, (_, i) => i),
    }) as {
      s: string;
      l: unknown[];
    };
    expect(out.s).toHaveLength(501);
    expect(out.l).toHaveLength(51);
    expect(out.l.at(-1)).toBe('[+30]');
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i += 1) deep = { d: deep };
    expect(JSON.stringify(redactContext(deep))).toContain('[truncated]');
  });
});

describe('paths', () => {
  it('getPath / setPath / depthOf / deepEqual', () => {
    expect(getPath({ a: { b: [10, 20] } }, 'a.b.1')).toBe(20);
    expect(getPath({ a: [1] }, 'a[]')).toEqual([1]);
    expect(getPath({ a: 1 }, 'a.b')).toBeUndefined();
    const target: Record<string, unknown> = {};
    setPath(target, 'a.b.c', 1);
    setPath(target, '__proto__.x', 1);
    setPath(target, 'a.constructor', 1);
    expect(target).toEqual({ a: { b: { c: 1 } } });
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
    expect(depthOf({ a: { b: { c: 1 } } })).toBe(3);
    expect(depthOf([1, [2]])).toBe(2);
    expect(depthOf('x')).toBe(0);
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual([1], { 0: 1 })).toBe(false);
  });
});
