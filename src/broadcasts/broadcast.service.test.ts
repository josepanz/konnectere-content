import { describe, expect, it, vi } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { broadcastSchemas } from './broadcast.dto.js';

const DAY = 86_400_000;

async function setup(extraEnv: Record<string, string> = {}) {
  const s = buildServices(extraEnv);
  const schemas = broadcastSchemas(s.cfg);
  const parse = (input: unknown) => schemas.create.parse(input);
  // Usuarios vistos con atributos jerárquicos (adaptador claims).
  for (const u of ['u1', 'u2', 'u3', 'u4'])
    await s.repo.touchUser(u, u === 'u4' ? ['crm:orders.read'] : []);
  await s.repo.setUserAttributes([
    { userId: 'u1', tenantId: 't1', groupId: 'g1', unitId: 'a' },
    { userId: 'u2', tenantId: 't1', groupId: 'g1', unitId: 'b' },
    { userId: 'u3', tenantId: 't2', groupId: 'g2', unitId: 'a' },
    { userId: 'u4', tenantId: 't1', groupId: 'g2', unitId: 'a' },
  ]);
  const inbox = async (userId: string) =>
    (await s.notifications.list(userId, {})).items.map((i) => i.title);
  return { s, parse, inbox };
}

const base = { title: 'Aviso', body: 'Cuerpo' };

describe('segmentación del broadcast', () => {
  it.each([
    ['ALL', { type: 'ALL' }, ['u1', 'u2', 'u3', 'u4']],
    ['TENANT', { type: 'TENANT', selectors: [{ tenant: 't1' }] }, ['u1', 'u2', 'u4']],
    ['GROUP', { type: 'GROUP', selectors: [{ group: 'g2' }] }, ['u3', 'u4']],
    [
      'GROUP acotado a tenant',
      { type: 'GROUP', selectors: [{ group: 'g2', tenant: 't1' }] },
      ['u4'],
    ],
    ['UNIT', { type: 'UNIT', selectors: [{ unit: 'a', tenant: 't1' }] }, ['u1', 'u4']],
    ['USER', { type: 'USER', selectors: [{ user: 'u2' }, { user: 'u3' }] }, ['u2', 'u3']],
  ])('%s', async (_name, target, expected) => {
    const { s, parse, inbox } = await setup();
    const view = await s.broadcasts.create(parse({ ...base, target }), 'admin-1');
    expect(view.status).toBe('SENT');
    expect(view.recipients).toBe(expected.length);
    for (const u of ['u1', 'u2', 'u3', 'u4']) {
      expect(await inbox(u)).toEqual(expected.includes(u) ? ['Aviso'] : []);
    }
  });

  it('combina destino y permiso (intersección) y admite sólo permiso', async () => {
    const { s, parse, inbox } = await setup();
    const both = await s.broadcasts.create(
      parse({
        ...base,
        target: { type: 'TENANT', selectors: [{ tenant: 't1' }] },
        permission: 'crm:orders.read',
      }),
      'a',
    );
    expect(both.recipients).toBe(1);
    expect(await inbox('u4')).toEqual(['Aviso']);
    const only = await s.broadcasts.create(parse({ ...base, permission: 'crm:orders.read' }), 'a');
    expect(only.recipients).toBe(1);
    expect(only.target).toEqual({ type: 'ALL', selectors: [] });
  });

  it('el alta exige destino explícito y selectores coherentes con el tipo', async () => {
    const { parse } = await setup();
    expect(() => parse(base)).toThrow(/target/);
    expect(() =>
      parse({ ...base, target: { type: 'ALL', selectors: [{ tenant: 'x' }] } }),
    ).toThrow();
    expect(() =>
      parse({ ...base, target: { type: 'UNIT', selectors: [{ tenant: 'x' }] } }),
    ).toThrow(/falta unit/);
    expect(() =>
      parse({ ...base, target: { type: 'USER', selectors: [{ user: 'a', unit: 'b' }] } }),
    ).toThrow(/sólo admite user/);
    expect(() => parse({ ...base, target: { type: 'TENANT', selectors: [] } })).toThrow(
      /al menos un selector/,
    );
  });

  it('respeta el tope de destinatarios RECIPIENT_MAX', async () => {
    const { s, parse } = await setup({ RECIPIENT_MAX: '2' });
    const view = await s.broadcasts.create(parse({ ...base, target: { type: 'ALL' } }), 'a');
    expect(view.status).toBe('FAILED');
    expect(view.error).toMatch(/RECIPIENT_MAX/);
  });

  it('previewRecipients cuenta sin enviar', async () => {
    const { s } = await setup();
    expect(
      await s.broadcasts.previewRecipients({ type: 'UNIT', selectors: [{ unit: 'a' }] }),
    ).toEqual({ recipients: 3, resolver: 'claims' });
    expect(s.repo.notifications).toHaveLength(0);
  });
});

describe('publishAt y expireAt', () => {
  it('publishAt futuro queda SCHEDULED y no aparece hasta que el scheduler lo envía', async () => {
    const { s, parse, inbox } = await setup();
    const at = new Date(Date.now() + DAY);
    const view = await s.broadcasts.create(
      parse({ ...base, target: { type: 'ALL' }, publishAt: at.toISOString() }),
      'a',
    );
    expect(view.status).toBe('SCHEDULED');
    expect(await inbox('u1')).toEqual([]);
    expect(await s.jobs.runBroadcasts(new Date())).toMatchObject({ ran: true, dispatched: 0 });
    expect(await s.jobs.runBroadcasts(new Date(at.getTime() + 1000))).toMatchObject({
      ran: true,
      dispatched: 1,
    });
    expect(await inbox('u1')).toEqual(['Aviso']);
    expect((await s.broadcasts.get(view.id)).status).toBe('SENT');
    // segunda pasada: nada que enviar (no se duplica)
    expect(await s.jobs.runBroadcasts(new Date(at.getTime() + 2000))).toMatchObject({
      dispatched: 0,
    });
    expect(s.repo.notifications).toHaveLength(4);
  });

  it('con el advisory lock tomado por otra réplica no corre', async () => {
    const { s } = await setup();
    s.repo.lockHeld = true;
    expect(await s.jobs.runBroadcasts()).toMatchObject({ ran: false, dispatched: 0 });
  });

  it('dos réplicas no duplican: el reclamo es atómico', async () => {
    const { s, parse } = await setup();
    const at = new Date(Date.now() + DAY);
    await s.broadcasts.create(
      parse({ ...base, target: { type: 'ALL' }, publishAt: at.toISOString() }),
      'a',
    );
    const later = new Date(at.getTime() + 1000);
    const [a, b] = await Promise.all([s.broadcasts.runDue(later), s.broadcasts.runDue(later)]);
    expect(a.dispatched + b.dispatched).toBe(1);
    expect(s.repo.notifications).toHaveLength(4);
  });

  it('un SENDING colgado vuelve a SCHEDULED y se reenvía sin duplicar usuarios', async () => {
    const { s, parse } = await setup();
    const at = new Date(Date.now() + DAY);
    const view = await s.broadcasts.create(
      parse({ ...base, target: { type: 'ALL' }, publishAt: at.toISOString() }),
      'a',
    );
    const later = new Date(at.getTime() + 1000);
    await s.messaging.claimBroadcast(view.id, later); // el proceso "cayó" tras reclamar
    const record = await s.messaging.findBroadcast(view.id);
    if (record) record.updatedAt = new Date(later.getTime() - 3_600_000);
    const result = await s.broadcasts.runDue(later);
    expect(result).toEqual({ dispatched: 1, requeued: 1 });
    expect(s.repo.notifications).toHaveLength(4);
  });

  it('expireAt: deja de mostrarse y se puede ajustar luego del envío', async () => {
    const { s, parse, inbox } = await setup();
    const view = await s.broadcasts.create(
      parse({
        ...base,
        target: { type: 'ALL' },
        expireAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      'a',
    );
    expect(await inbox('u1')).toEqual(['Aviso']);
    expect(await s.repo.countUnread('u1', new Date(Date.now() + DAY))).toBe(0);
    const edited = await s.broadcasts.update(
      view.id,
      { expireAt: new Date(Date.now() + 10 * DAY) },
      view.version,
      'admin-2',
    );
    expect(edited.expireAt).not.toBeNull();
    expect(await s.repo.countUnread('u1', new Date(Date.now() + DAY))).toBe(1);
    expect(() =>
      parse({
        ...base,
        target: { type: 'ALL' },
        publishAt: '2030-01-02T00:00:00Z',
        expireAt: '2030-01-01T00:00:00Z',
      }),
    ).toThrow(/posterior/);
  });
});

describe('administración del broadcast', () => {
  it('edita con versión (409), conserva la autoría y vuelve a programar un FAILED', async () => {
    const { s, parse } = await setup();
    const at = new Date(Date.now() + DAY).toISOString();
    const view = await s.broadcasts.create(
      parse({ ...base, target: { type: 'ALL' }, publishAt: at }),
      'admin-1',
    );
    expect(view).toMatchObject({ createdBy: 'admin-1', updatedBy: 'admin-1', version: 1 });
    const edited = await s.broadcasts.update(view.id, { title: 'Nuevo' }, 1, 'admin-2');
    expect(edited).toMatchObject({
      title: 'Nuevo',
      version: 2,
      createdBy: 'admin-1',
      updatedBy: 'admin-2',
    });
    await expect(s.broadcasts.update(view.id, { title: 'X' }, 1, 'admin-3')).rejects.toThrow(
      /cambió/,
    );
  });

  it('enviado: sólo expireAt, activar/desactivar y borrar; desactivar oculta de los inbox', async () => {
    const { s, parse, inbox } = await setup();
    const view = await s.broadcasts.create(parse({ ...base, target: { type: 'ALL' } }), 'a');
    await expect(s.broadcasts.update(view.id, { title: 'No' }, view.version, 'a')).rejects.toThrow(
      /ya se envió/,
    );
    const off = await s.broadcasts.setActive(view.id, false, view.version, 'admin-2');
    expect(off).toMatchObject({ active: false, updatedBy: 'admin-2' });
    expect(await inbox('u1')).toEqual([]);
    expect(await s.repo.countUnread('u1')).toBe(0);
    const on = await s.broadcasts.setActive(view.id, true, off.version, 'a');
    expect(await inbox('u1')).toEqual(['Aviso']);
    await s.broadcasts.remove(view.id, on.version, 'admin-3');
    expect(await inbox('u1')).toEqual([]);
    await expect(s.broadcasts.get(view.id)).rejects.toThrow(/no encontrado/);
    const row = await s.messaging.findBroadcast(view.id);
    expect(row).toMatchObject({ deletedBy: 'admin-3' });
    expect((await s.broadcasts.list({ limit: 10, deleted: true })).items).toHaveLength(1);
    expect((await s.broadcasts.list({ limit: 10 })).items).toHaveLength(0);
  });

  it('desactivar, reactivar y borrar emiten unread-count por SSE a los destinatarios', async () => {
    const { s, parse } = await setup();
    await s.hub.onModuleInit();
    const view = await s.broadcasts.create(
      parse({ ...base, target: { type: 'USER', selectors: [{ user: 'u1' }] } }),
      'a',
    );
    const seen: unknown[] = [];
    s.hub.listen('u1', (e) => seen.push([e.event, e.data]));
    const other = vi.fn();
    s.hub.listen('u2', other);
    const off = await s.broadcasts.setActive(view.id, false, view.version, 'a');
    expect(seen).toEqual([['unread-count', { count: 0 }]]);
    const on = await s.broadcasts.setActive(view.id, true, off.version, 'a');
    expect(seen.at(-1)).toEqual(['unread-count', { count: 1 }]);
    await s.broadcasts.remove(view.id, on.version, 'a');
    expect(seen.at(-1)).toEqual(['unread-count', { count: 0 }]);
    expect(seen).toHaveLength(3);
    expect(other).not.toHaveBeenCalled();
    await s.hub.onModuleDestroy();
  });

  it('un broadcast inactivo programado no se envía; al reactivarlo sí', async () => {
    const { s, parse } = await setup();
    const at = new Date(Date.now() + DAY);
    const view = await s.broadcasts.create(
      parse({ ...base, target: { type: 'ALL' }, publishAt: at.toISOString() }),
      'a',
    );
    const off = await s.broadcasts.setActive(view.id, false, 1, 'a');
    const later = new Date(at.getTime() + 1000);
    expect((await s.broadcasts.runDue(later)).dispatched).toBe(0);
    await s.broadcasts.setActive(view.id, true, off.version, 'a');
    expect((await s.broadcasts.runDue(later)).dispatched).toBe(1);
  });

  it('listado con filtros y estadísticas agregadas (sin exponer notificaciones)', async () => {
    const { s, parse } = await setup();
    const a = await s.broadcasts.create(
      parse({ ...base, title: 'Alfa', target: { type: 'ALL' } }),
      'a',
    );
    await s.broadcasts.create(
      parse({
        ...base,
        title: 'Beta',
        target: { type: 'ALL' },
        publishAt: new Date(Date.now() + DAY).toISOString(),
      }),
      'a',
    );
    expect(
      (await s.broadcasts.list({ limit: 10, status: 'SENT' })).items.map((i) => i.title),
    ).toEqual(['Alfa']);
    expect((await s.broadcasts.list({ limit: 10, q: 'bet' })).items.map((i) => i.title)).toEqual([
      'Beta',
    ]);
    const page = await s.broadcasts.list({ limit: 1 });
    expect(page.nextCursor).not.toBeNull();
    const second = await s.broadcasts.list({ limit: 1, cursor: page.nextCursor as string });
    expect(second.items).toHaveLength(1);
    await s.notifications.markRead(
      'u1',
      s.repo.notifications.find((n) => n.userId === 'u1')?.id as string,
    );
    expect((await s.broadcasts.get(a.id)).stats).toEqual({ delivered: 4, read: 1 });
  });
});

describe('adaptador http de destinatarios', () => {
  it('delega en el directorio, valida la respuesta y respeta el tope', async () => {
    const { HttpRecipientResolver } = await import('../targeting/recipient-resolver.js');
    const s = buildServices({
      RECIPIENT_RESOLVER: 'http',
      RECIPIENT_HTTP_URL: 'http://dir.example.test/members',
      RECIPIENT_HTTP_HEADERS: '{"x-api-key":"k"}',
      RECIPIENT_MAX: '2',
    });
    const calls: { url: string; init: RequestInit }[] = [];
    const reply =
      (body: unknown, status = 200) =>
      async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
      };
    const target = { type: 'UNIT' as const, selectors: [{ unit: 'a' }] };
    const ok = new HttpRecipientResolver(s.repo, s.cfg, reply({ userIds: ['x', 'y', 'x'] }));
    expect(await ok.resolve(target)).toEqual(['x', 'y']);
    expect(calls[0]?.init.headers).toMatchObject({ 'x-api-key': 'k' });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      type: 'UNIT',
      selectors: [{ unit: 'a' }],
    });
    await expect(
      new HttpRecipientResolver(s.repo, s.cfg, reply({ userIds: ['a', 'b', 'c'] })).resolve(target),
    ).rejects.toThrow(/RECIPIENT_MAX/);
    await expect(
      new HttpRecipientResolver(s.repo, s.cfg, reply({ nope: 1 })).resolve(target),
    ).rejects.toThrow(/Respuesta inválida/);
    await expect(
      new HttpRecipientResolver(s.repo, s.cfg, reply({}, 500)).resolve(target),
    ).rejects.toThrow(/HTTP 500/);
    const down = new HttpRecipientResolver(s.repo, s.cfg, () => Promise.reject(new Error('x')));
    await expect(down.resolve(target)).rejects.toThrow(/no respondió/);
    // USER no consulta al directorio
    expect(await ok.resolve({ type: 'USER', selectors: [{ user: 'z' }] })).toEqual(['z']);
    expect(calls).toHaveLength(4);
  });
});
