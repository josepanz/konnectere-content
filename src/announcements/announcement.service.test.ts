import { describe, expect, it } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { announcementSchemas } from './announcement.dto.js';
import { dayKey } from './announcement.service.js';

const DAY = 86_400_000;

async function setup(extraEnv: Record<string, string> = {}) {
  const s = buildServices(extraEnv);
  const schemas = announcementSchemas(s.cfg);
  const create = (input: unknown) => s.announcements.create(schemas.create.parse(input), 'admin-1');
  await s.repo.touchUser('u1', []);
  await s.repo.touchUser('u2', ['crm:orders.read']);
  await s.repo.setUserAttributes([
    { userId: 'u1', tenantId: 't1', unitId: 'a' },
    { userId: 'u2', tenantId: 't2', unitId: 'b' },
  ]);
  return { s, schemas, create };
}

const base = { title: 'Novedad', body: 'Texto', target: { type: 'ALL' } };

describe('anuncios al login', () => {
  it('lista por prioridad descendente y filtra por destino y permiso', async () => {
    const { s, create } = await setup();
    await create({ ...base, title: 'Baja', priority: 1 });
    await create({ ...base, title: 'Alta', priority: 90 });
    await create({
      ...base,
      title: 'Sólo t2',
      priority: 50,
      target: { type: 'TENANT', selectors: [{ tenant: 't2' }] },
    });
    await create({ ...base, title: 'Con permiso', priority: 40, permission: 'crm:orders.read' });
    const titles = async (userId: string, perms: string[] = []) =>
      (await s.announcements.pending(userId, perms)).map((a) => a.title);
    expect(await titles('u1')).toEqual(['Alta', 'Baja']);
    expect(await titles('u2', ['crm:orders.read'])).toEqual([
      'Alta',
      'Sólo t2',
      'Con permiso',
      'Baja',
    ]);
  });

  it('el tope diario es por anuncio y por usuario; no pasa del tope', async () => {
    const { s, create } = await setup();
    const a = await create({ ...base, dailyCap: 2 });
    const first = await s.announcements.markShown('u1', [], a.id);
    expect(first).toMatchObject({ shownToday: 1, remaining: 1, capped: false });
    expect((await s.announcements.pending('u1', []))[0]?.shownToday).toBe(1);
    expect(await s.announcements.markShown('u1', [], a.id)).toMatchObject({
      shownToday: 2,
      remaining: 0,
    });
    expect(await s.announcements.pending('u1', [])).toEqual([]);
    // un tercer registro no suma
    expect(await s.announcements.markShown('u1', [], a.id)).toMatchObject({
      shownToday: 2,
      capped: true,
    });
    // el estado es por usuario
    expect(await s.announcements.pending('u2', [])).toHaveLength(1);
  });

  it('el contador se reinicia al día siguiente (zona configurable)', async () => {
    const { s, create } = await setup({ ANNOUNCEMENT_TIMEZONE: 'America/Asuncion' });
    const a = await create({ ...base, dailyCap: 1 });
    const now = new Date('2026-12-13T12:00:00Z');
    await s.announcements.markShown('u1', [], a.id, now);
    expect(await s.announcements.pending('u1', [], now)).toEqual([]);
    expect(await s.announcements.pending('u1', [], new Date(now.getTime() + DAY))).toHaveLength(1);
    expect(dayKey(new Date('2026-12-13T01:00:00Z'), 'America/Asuncion')).toBe('2026-12-12');
    expect(dayKey(new Date('2026-12-13T01:00:00Z'), 'UTC')).toBe('2026-12-13');
  });

  it('no registra anuncios que el usuario no puede ver', async () => {
    const { s, create } = await setup();
    const a = await create({ ...base, target: { type: 'TENANT', selectors: [{ tenant: 't2' }] } });
    await expect(s.announcements.markShown('u1', [], a.id)).rejects.toThrow(/no encontrado/);
    await expect(
      s.announcements.markShown('u1', [], '00000000-0000-7000-8000-000000000000'),
    ).rejects.toThrow();
  });

  it('respeta la ventana publishAt/expireAt, active y la baja lógica', async () => {
    const { s, create } = await setup();
    const now = Date.now();
    await create({ ...base, title: 'Futuro', publishAt: new Date(now + DAY).toISOString() });
    await create({
      ...base,
      title: 'Vencido',
      publishAt: new Date(now - 2 * DAY).toISOString(),
      expireAt: new Date(now - DAY).toISOString(),
    });
    const live = await create({ ...base, title: 'Vigente' });
    expect((await s.announcements.pending('u1', [])).map((a) => a.title)).toEqual(['Vigente']);
    const off = await s.announcements.setActive(live.id, false, live.version, 'admin-2');
    expect(await s.announcements.pending('u1', [])).toEqual([]);
    await s.announcements.setActive(live.id, true, off.version, 'admin-2');
    await s.announcements.remove(live.id, undefined, 'admin-3');
    expect(await s.announcements.pending('u1', [])).toEqual([]);
  });

  it('valida el tope (1..máximo configurable), edita con versión y audita autoría', async () => {
    const { s, schemas, create } = await setup({ ANNOUNCEMENT_MAX_DAILY_CAP: '3' });
    expect(() => schemas.create.parse({ ...base, dailyCap: 4 })).toThrow();
    expect(() => schemas.create.parse({ ...base, dailyCap: 0 })).toThrow();
    expect(schemas.create.parse(base).dailyCap).toBe(1);
    const a = await create({ ...base, dailyCap: 3 });
    const edited = await s.announcements.update(a.id, { priority: 7 }, a.version, 'admin-2');
    expect(edited).toMatchObject({
      priority: 7,
      version: 2,
      createdBy: 'admin-1',
      updatedBy: 'admin-2',
    });
    await expect(s.announcements.update(a.id, { priority: 8 }, 1, 'x')).rejects.toThrow(/cambió/);
    expect((await s.announcements.list({ limit: 10 })).items).toHaveLength(1);
  });
});
