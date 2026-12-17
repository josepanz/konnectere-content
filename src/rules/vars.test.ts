import { describe, expect, it } from 'vitest';
import { placeholdersOf, renderHtmlBody, renderVars, valueText } from './vars.js';

const scope = {
  name: 'Ana <b>&"x"',
  n: 7,
  ok: true,
  list: ['a', 'b'],
  mixed: [{ a: 1 }],
  obj: { a: 1 },
  nested: { deep: { id: 'x y/z?&=' } },
  multi: 'línea 1\r\nlínea 2',
  big: 'z'.repeat(5000),
  empty: '',
};

describe('renderVars', () => {
  it('sustituye escalares y rutas anidadas, con espacios en la llave', () => {
    const r = renderVars('Hola {{ name }}, {{n}} {{ok}} {{nested.deep.id}}', scope, 'text');
    expect(r.output).toBe('Hola Ana <b>&"x", 7 true x y/z?&=');
    expect(r.missing).toEqual([]);
    expect(r.invalid).toEqual([]);
  });

  it('escapa HTML en el contexto html', () => {
    expect(renderVars('<p>{{name}}</p>', scope, 'html').output).toBe(
      '<p>Ana &lt;b&gt;&amp;&quot;x&quot;</p>',
    );
    expect(renderVars('{{name}}', { name: "a'`" }, 'html').output).toBe('a&#39;&#96;');
  });

  it('no escapa en texto, y aplana saltos de línea en una línea', () => {
    expect(renderVars('{{name}}', scope, 'text').output).toBe('Ana <b>&"x"');
    expect(renderVars('{{multi}}', scope, 'line').output).toBe('línea 1 línea 2');
    expect(renderVars('{{multi}}', scope, 'text').output).toBe('línea 1\r\nlínea 2');
  });

  it('url-encodea los valores (no la plantilla)', () => {
    const r = renderVars('/crm/deals/{{nested.deep.id}}?q=1', scope, 'url');
    expect(r.output).toBe('/crm/deals/x%20y%2Fz%3F%26%3D?q=1');
    expect(renderVars('/a/{{name}}', scope, 'url').output).toBe('/a/Ana%20%3Cb%3E%26%22x%22');
  });

  it('un valor faltante queda vacío y se informa, sin lanzar', () => {
    const r = renderVars('a {{nope}} b {{nested.zzz}} c {{empty}}', scope, 'text');
    expect(r.output).toBe('a  b  c ');
    expect(r.missing).toEqual(['nope', 'nested.zzz']);
  });

  it('un null cuenta como faltante', () => {
    expect(renderVars('{{x}}', { x: null }, 'text').missing).toEqual(['x']);
  });

  it('listas de escalares se unen; objetos y listas de objetos son inválidos', () => {
    const r = renderVars('{{list}} | {{obj}} | {{mixed}}', scope, 'text');
    expect(r.output).toBe('a, b |  | ');
    expect(r.invalid).toEqual(['obj', 'mixed']);
  });

  it('acota el largo de cada valor', () => {
    expect(renderVars('{{big}}', scope, 'text').output).toHaveLength(2000);
  });

  it('no evalúa código ni expresiones: sólo sustitución', () => {
    const r = renderVars('{{ constructor }} {{__proto__}} {{a+b}} ${n} {{#if n}}', scope, 'text');
    expect(r.output).toBe('  {{a+b}} ${n} {{#if n}}');
    expect(r.missing).toEqual(['constructor', '__proto__']);
  });

  it('no atraviesa el prototipo (sólo propiedades propias)', () => {
    const r = renderVars('{{name.length}} {{list.length}} {{list.map}}', scope, 'text');
    expect(r.output).toBe(' 2 ');
    expect(r.missing).toEqual(['name.length', 'list.map']);
  });

  it('acepta el sufijo [] de listas', () => {
    expect(renderVars('{{list[]}}', scope, 'text').output).toBe('a, b');
  });

  it('el valor sustituido no se vuelve a interpretar', () => {
    expect(renderVars('{{a}}', { a: '{{b}}', b: 'x' }, 'text').output).toBe('{{b}}');
  });
});

describe('renderHtmlBody / placeholdersOf / valueText', () => {
  it('convierte saltos de línea en <br> con los valores escapados', () => {
    expect(renderHtmlBody('Hola {{name}}\nChau', scope).output).toBe(
      'Hola Ana &lt;b&gt;&amp;&quot;x&quot;<br>Chau',
    );
  });
  it('lista las variables usadas', () => {
    expect(placeholdersOf('{{a}} {{ b.c }} {{a}}')).toEqual(['a', 'b.c']);
  });
  it('valueText', () => {
    expect(valueText(3)).toBe('3');
    expect(valueText(['a', 2])).toBe('a, 2');
    expect(valueText({})).toBeUndefined();
    expect(valueText(null)).toBeUndefined();
  });
});
