import { describe, expect, it } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { wrapWithLayout } from './template.service.js';
import { DEFAULT_LAYOUT } from './seed.js';

const layout = {
  ...DEFAULT_LAYOUT,
  id: 'l',
  version: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('TemplateService', () => {
  it('seed es idempotente y no pisa ediciones', async () => {
    const s = buildServices();
    const created = await s.templates.seed();
    expect(created).toBeGreaterThan(5);
    const welcome = s.repo.templates.find((t) => t.key === 'welcome' && t.locale === 'es');
    await s.repo.updateTemplate(welcome?.id as string, { subject: 'Editada' });
    expect(await s.templates.seed()).toBe(0);
    expect(s.repo.templates.find((t) => t.id === welcome?.id)?.subject).toBe('Editada');
    expect(s.repo.layouts).toHaveLength(1);
  });
  it('seed no recrea una plantilla desactivada ni falla si otra réplica insertó la misma', async () => {
    const s = buildServices();
    await s.templates.seed();
    const reset = s.repo.templates.find((t) => t.key === 'password-reset' && t.locale === 'es');
    await s.repo.updateTemplate(reset?.id as string, { active: false });
    const before = s.repo.templates.length;
    expect(await s.templates.seed()).toBe(0);
    expect(s.repo.templates).toHaveLength(before);

    const racy = buildServices();
    const original = racy.repo.createTemplate.bind(racy.repo);
    let calls = 0;
    racy.repo.createTemplate = (input) =>
      ++calls === 1 ? Promise.reject(new Error('unique')) : original(input);
    const created = await racy.templates.seed();
    expect(created).toBeGreaterThan(5);
    expect(racy.repo.templates.some((t) => t.key === 'password-reset')).toBe(true);
  });
  it('onApplicationBootstrap siembra según SEED_DEFAULT_TEMPLATES y tolera fallos', async () => {
    const on = buildServices();
    await on.templates.onApplicationBootstrap();
    expect(on.repo.templates.length).toBeGreaterThan(0);
    const off = buildServices({ SEED_DEFAULT_TEMPLATES: 'false' });
    await off.templates.onApplicationBootstrap();
    expect(off.repo.templates).toHaveLength(0);
    const broken = buildServices();
    broken.repo.findLayoutByBrand = () => Promise.reject(new Error('db'));
    await expect(broken.templates.onApplicationBootstrap()).resolves.toBeUndefined();
  });
  it('usa la versión activa más alta; las inactivas se ignoran', async () => {
    const s = buildServices();
    const v1 = await s.repo.createTemplate({
      key: 'k',
      channel: 'sms',
      locale: 'es',
      bodyText: 'v1 {{x}}',
    });
    const v2 = await s.repo.createTemplate({
      key: 'k',
      channel: 'sms',
      locale: 'es',
      bodyText: 'v2 {{x}}',
    });
    expect((await s.templates.render({ key: 'k', channel: 'sms', data: { x: 1 } })).text).toBe(
      'v2 1',
    );
    await s.repo.updateTemplate(v2.id, { active: false });
    expect(
      (await s.templates.render({ key: 'k', channel: 'sms', data: { x: 1 } })).templateVersion,
    ).toBe(v1.version);
  });
  it('layout por marca con fallback al por defecto', async () => {
    const s = buildServices();
    await s.templates.seed();
    await s.repo.createLayout({
      ...DEFAULT_LAYOUT,
      brandId: 'acme',
      name: 'Acme <SA>',
      primaryColor: '#ff0000',
    });
    const data = { name: 'Ana', url: 'u' };
    const acme = await s.templates.render({
      key: 'welcome',
      channel: 'email',
      brandId: 'acme',
      data,
    });
    expect(acme.html).toContain('Acme &lt;SA&gt;');
    expect(acme.html).toContain('#ff0000');
    const unknown = await s.templates.render({
      key: 'welcome',
      channel: 'email',
      brandId: 'nope',
      data,
    });
    expect(unknown.html).toContain('Konnectere');
    expect(acme).toMatchObject({ locale: 'es', templateKey: 'welcome', templateVersion: 1 });
  });
  it('sin layout devuelve el cuerpo tal cual; colores inválidos caen al valor por defecto', async () => {
    const s = buildServices();
    await s.repo.createTemplate({
      key: 'x',
      channel: 'email',
      locale: 'es',
      subject: 's',
      bodyHtml: '<p>{{a}}</p>',
      bodyText: '',
    });
    const out = await s.templates.render({ key: 'x', channel: 'email', data: { a: '<i>' } });
    expect(out.html).toBe('<p>&lt;i&gt;</p>');
    expect(out.text).toBe('<i>');
    const html = wrapWithLayout(
      '<p>x</p>',
      { ...layout, backgroundColor: 'red;}</style><script>', primaryColor: 'javascript:' },
      {},
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('#f4f4f5');
    expect(html).toContain('#2563eb');
  });
});
