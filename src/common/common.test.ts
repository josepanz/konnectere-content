import { describe, expect, it } from 'vitest';
import {
  ContentCipher,
  EncryptionUnavailableError,
  canonicalJson,
  maskRecipient,
  sha256Hex,
} from './crypto.js';
import { escapeHtml, htmlToText, renderTemplate, TemplateRenderError } from './render.js';
import { decodeCursor, encodeCursor } from '../repository/content.repository.js';
import { parseOrBadRequest } from './zod.js';
import { z } from 'zod';

describe('renderTemplate', () => {
  it('escapa HTML en el contexto html (XSS)', () => {
    const out = renderTemplate(
      '<p>Hola {{name}}</p>',
      { name: '<script>alert("x")</script>&\'`' },
      'html',
    );
    expect(out).toBe(
      '<p>Hola &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;&#96;</p>',
    );
    expect(escapeHtml('a&b')).toBe('a&amp;b');
  });
  it('no escapa en texto y soporta rutas, espacios y números', () => {
    expect(
      renderTemplate(
        '{{ user.name }} <{{n}}> {{ok}}',
        { user: { name: 'A&B' }, n: 3, ok: true },
        'text',
      ),
    ).toBe('A&B <3> true');
  });
  it('prohíbe CR/LF en el asunto (inyección de cabeceras)', () => {
    expect(() => renderTemplate('Hola {{n}}', { n: 'x\r\nBcc: a@b.c' }, 'subject')).toThrow(
      TemplateRenderError,
    );
    expect(() => renderTemplate('a\nb {{n}}', { n: 'x' }, 'subject')).toThrow(/saltos de línea/);
    expect(renderTemplate('Hola {{n}}', { n: 'Ana' }, 'subject')).toBe('Hola Ana');
  });
  it('falla con claves ausentes o tipos no soportados; ignora propiedades heredadas', () => {
    expect(() => renderTemplate('{{a}} {{b.c}}', { a: 1 }, 'text')).toThrow(
      /Faltan valores para: b\.c/,
    );
    expect(() => renderTemplate('{{o}}', { o: { x: 1 } }, 'text')).toThrow(
      /string, number o boolean/,
    );
    expect(() => renderTemplate('{{constructor}}', {}, 'text')).toThrow(/Faltan/);
    expect(() => renderTemplate('{{__proto__}}', {}, 'text')).toThrow(/Faltan/);
  });
  it('htmlToText', () => {
    expect(htmlToText('<style>a{}</style><h1>T</h1><p>a &amp; b<br>c</p>')).toBe('T\na & b\nc');
  });
  it('htmlToText conserva el comportamiento con `<` sueltos, `<>` y anidados', () => {
    expect(htmlToText('1 < 2 y 3 > 2')).toBe('1  2');
    expect(htmlToText('a <> b')).toBe('a <> b');
    expect(htmlToText('x<a href="u">y</a>z')).toBe('xyz');
    expect(htmlToText('a <b <i>c')).toBe('a c');
    expect(htmlToText('sin etiquetas')).toBe('sin etiquetas');
    expect(htmlToText('&lt;b&gt; &quot;x&quot; &#39;y&#39;')).toBe('<b> "x" \'y\'');
    expect(htmlToText('a<scr<script>x</script>ipt>alert(1)</script>b')).toBe('ab');
    // Una sola pasada: `&amp;lt;` es el texto literal `&lt;`, no `<`.
    expect(htmlToText('&amp;lt;')).toBe('&lt;');
  });
  it('htmlToText es lineal con entradas patológicas', () => {
    const started = Date.now();
    expect(htmlToText('<'.repeat(200_000))).toBe('<'.repeat(200_000));
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('ContentCipher', () => {
  const k1 = { keyId: 'k1', key: Buffer.alloc(32, 1) };
  const k2 = { keyId: 'k2', key: Buffer.alloc(32, 2) };

  it('cifra y descifra (AES-GCM) con iv aleatorio', () => {
    const cipher = new ContentCipher([k1]);
    const plain = 'secreto-de-largo-suficiente-para-no-coincidir-por-azar';
    const a = cipher.seal(plain);
    const b = cipher.seal(plain);
    expect(a.keyId).toBe('k1');
    expect(a.payload).not.toBe(b.payload);
    expect(a.payload).not.toContain(plain);
    expect(cipher.open(a)).toBe(plain);
  });
  it('rota claves: cifra con la activa y descifra con cualquiera', () => {
    const old = new ContentCipher([k1]).seal('viejo');
    const rotated = new ContentCipher([k1, k2], 'k2');
    expect(rotated.seal('nuevo').keyId).toBe('k2');
    expect(rotated.open(old)).toBe('viejo');
  });
  it('detecta manipulación, keyId cambiado y claves desconocidas', () => {
    const cipher = new ContentCipher([k1, k2]);
    const sealed = cipher.seal('x');
    const [iv, tag, data] = sealed.payload.split('.');
    const flipped = Buffer.from(data as string, 'base64');
    flipped[0] = (flipped[0] as number) ^ 1;
    expect(() =>
      cipher.open({ ...sealed, payload: `${iv}.${tag}.${flipped.toString('base64')}` }),
    ).toThrow();
    expect(() => cipher.open({ ...sealed, keyId: 'k2' })).toThrow();
    expect(() => cipher.open({ ...sealed, keyId: 'zzz' })).toThrow(/desconocida/);
    expect(() => cipher.open({ ...sealed, payload: 'a.b' })).toThrow(/inválido/);
  });
  it('sin claves no está habilitado', () => {
    const cipher = new ContentCipher([]);
    expect(cipher.enabled).toBe(false);
    expect(() => cipher.seal('x')).toThrow(EncryptionUnavailableError);
  });
});

describe('helpers', () => {
  it('canonicalJson ordena claves y omite undefined', () => {
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: 2 }], z: null })).toBe(
      '{"a":[{"c":2}],"b":1,"z":null}',
    );
    expect(sha256Hex(canonicalJson({ a: 1, b: 2 }))).toBe(sha256Hex(canonicalJson({ b: 2, a: 1 })));
    expect(canonicalJson(undefined)).toBe('null');
  });
  it('maskRecipient', () => {
    expect(maskRecipient('jose@example.test')).toBe('jo***@example.test');
    expect(maskRecipient('+595981123456')).toBe('+59***56');
    expect(maskRecipient('1234')).toBe('***');
  });
  it('cursor ida y vuelta, e inválidos', () => {
    const cursor = { createdAt: new Date('2026-01-01T00:00:00Z'), id: 'abc' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor('###')).toBeNull();
    expect(decodeCursor(Buffer.from('"x"').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('{"t":"nope","i":"a"}').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('{"t":1,"i":"a"}').toString('base64url'))).toBeNull();
  });
  it('parseOrBadRequest', () => {
    expect(parseOrBadRequest(z.object({ a: z.number() }), { a: 1 })).toEqual({ a: 1 });
    try {
      parseOrBadRequest(z.object({ a: z.number() }), { a: 'x' });
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify((error as { getResponse(): unknown }).getResponse())).toMatch(/a:/);
    }
  });
});
