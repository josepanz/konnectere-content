import { describe, expect, it } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { deviceSeenSchema, eventCreate, notifyEventSchema } from './event.dto.js';
import { SEED_TEMPLATES } from '../templates/seed.js';

const caller = { callerId: 'auth', sourceService: 'auth-bff' };

async function setup(extraEnv: Record<string, string> = {}) {
  const s = buildServices(extraEnv);
  await s.eventService.onApplicationBootstrap();
  await s.templates.seed();
  await s.repo.createTemplate({
    key: 'order-shipped',
    channel: 'email',
    locale: 'es',
    subject: 'Envío {{n}}',
    bodyText: 'Pedido {{n}}',
  });
  await s.repo.createTemplate({
    key: 'order-shipped',
    channel: 'inbox',
    locale: 'es',
    subject: 'Envío',
    bodyText: 'Pedido {{n}}',
  });
  await s.repo.createTemplate({
    key: 'order-shipped',
    channel: 'sms',
    locale: 'es',
    bodyText: 'Pedido {{n}}',
  });
  const event = await s.eventService.create(
    eventCreate.parse({
      key: 'order.shipped',
      name: 'Pedido enviado',
      defaultChannels: ['email', 'inbox', 'sms'],
      templates: { email: 'order-shipped', inbox: 'order-shipped', sms: 'order-shipped' },
    }),
    'admin-1',
  );
  return { s, event };
}

const notify = (s: Awaited<ReturnType<typeof setup>>['s'], key: string, extra: object = {}) =>
  s.eventService.notifyUser(
    notifyEventSchema.parse({
      eventKey: 'order.shipped',
      userId: 'u1',
      contact: { email: 'u1@example.test', phone: '+595981000000' },
      templateData: { n: 7 },
      ...extra,
    }),
    key,
    caller,
  );

describe('catálogo de eventos', () => {
  it('siembra los eventos de seguridad como obligatorios y de sistema, sin pisar ediciones', async () => {
    const { s } = await setup();
    const list = await s.eventService.list();
    expect(list.filter((e) => e.system).map((e) => [e.key, e.mandatory])).toEqual([
      ['security.new-device', true],
      ['security.password-changed', true],
    ]);
    await s.eventService.onApplicationBootstrap();
    expect(await s.eventService.list()).toHaveLength(3);
  });

  it('alta con clave duplicada 409; los de sistema no se borran ni dejan de ser obligatorios', async () => {
    const { s, event } = await setup();
    await expect(
      s.eventService.create(
        eventCreate.parse({ key: 'order.shipped', name: 'x', defaultChannels: ['inbox'] }),
        'a',
      ),
    ).rejects.toThrow(/Ya existe/);
    const sys = (await s.eventService.list()).find((e) => e.system);
    await expect(s.eventService.remove(sys?.id as string)).rejects.toThrow(/no se pueden borrar/);
    await expect(
      s.eventService.update(sys?.id as string, { mandatory: false }, sys?.version as number, 'a'),
    ).rejects.toThrow(/obligatorio/);
    const edited = await s.eventService.update(
      event.id,
      { name: 'Otro' },
      event.version,
      'admin-2',
    );
    expect(edited).toMatchObject({
      name: 'Otro',
      version: 2,
      createdBy: 'admin-1',
      updatedBy: 'admin-2',
    });
    await expect(s.eventService.update(event.id, { name: 'Z' }, 1, 'a')).rejects.toThrow(/cambió/);
    await s.eventService.remove(event.id);
    await expect(s.eventService.get(event.id)).rejects.toThrow(/no encontrado/);
  });

  it('valida la clave y la plantilla por canal', () => {
    expect(() =>
      eventCreate.parse({ key: 'Mala Clave', name: 'x', defaultChannels: ['inbox'] }),
    ).toThrow();
    expect(() => eventCreate.parse({ key: 'a.b', name: 'x', defaultChannels: [] })).toThrow();
    expect(() =>
      eventCreate.parse({
        key: 'a.b',
        name: 'x',
        defaultChannels: ['inbox'],
        templates: { inbox: 'Mala Clave' },
      }),
    ).toThrow();
  });
});

describe('notify-user/event', () => {
  it('envía por los canales por defecto con la plantilla de cada canal', async () => {
    const { s } = await setup();
    const result = await notify(s, 'evt-key-0001');
    expect(result.channels.map((c) => [c.channel, c.status])).toEqual([
      ['email', 'sent'],
      ['inbox', 'sent'],
      ['sms', 'sent'],
    ]);
    expect(s.emailA.sent[0]).toMatchObject({ to: 'u1@example.test', subject: 'Envío 7' });
    expect(s.sms.sent[0]).toMatchObject({ to: '+595981000000', text: 'Pedido 7' });
    expect(s.repo.notifications[0]).toMatchObject({
      userId: 'u1',
      category: 'system',
      body: 'Pedido 7',
    });
  });

  it('es idempotente por canal y detecta la misma clave con otro contenido', async () => {
    const { s } = await setup();
    await notify(s, 'evt-key-0002');
    const again = await notify(s, 'evt-key-0002');
    expect(again.channels.every((c) => c.replayed === true)).toBe(true);
    expect(s.emailA.sent).toHaveLength(1);
    expect(s.repo.notifications).toHaveLength(1);
    await expect(notify(s, 'evt-key-0002', { templateData: { n: 8 } })).rejects.toThrow(
      /contenido distinto/,
    );
  });

  it('respeta las preferencias del usuario y omite canales sin contacto', async () => {
    const { s } = await setup();
    await s.preferences.set('u1', [
      { eventKey: 'order.shipped', channel: 'email', enabled: false },
    ]);
    const result = await notify(s, 'evt-key-0003', { contact: { email: 'u1@example.test' } });
    expect(result.channels).toEqual([
      { channel: 'email', status: 'skipped', reason: 'preference_disabled' },
      expect.objectContaining({ channel: 'inbox', status: 'sent' }),
      { channel: 'sms', status: 'skipped', reason: 'no_contact' },
    ]);
    expect(s.emailA.sent).toHaveLength(0);
  });

  it('los eventos obligatorios ignoran las preferencias; desconocido o inactivo 404', async () => {
    const { s } = await setup();
    await s.repo.touchUser('u1', []);
    // forzamos una preferencia "apagada" directamente en el repositorio (no pasaría por la API)
    await s.messaging.setPreferences('u1', [
      { eventKey: 'security.new-device', channel: 'email', enabled: false },
    ]);
    const result = await s.eventService.notifyUser(
      notifyEventSchema.parse({
        eventKey: 'security.new-device',
        userId: 'u1',
        contact: { email: 'u1@example.test' },
        templateData: { device: 'X', when: 'hoy' },
      }),
      'evt-key-0004',
      caller,
    );
    expect(result.channels.find((c) => c.channel === 'email')?.status).toBe('sent');
    await expect(
      s.eventService.notifyUser(
        notifyEventSchema.parse({ eventKey: 'no.existe', userId: 'u1' }),
        'evt-key-0005',
        caller,
      ),
    ).rejects.toThrow(/desconocido/);
  });

  it('un canal sin plantilla falla en ese canal sin abortar los demás', async () => {
    const { s } = await setup();
    await s.eventService.create(
      eventCreate.parse({
        key: 'x.y',
        name: 'x',
        defaultChannels: ['sms', 'inbox'],
        templates: { sms: 'no-existe', inbox: 'order-shipped' },
      }),
      'a',
    );
    const result = await s.eventService.notifyUser(
      notifyEventSchema.parse({
        eventKey: 'x.y',
        userId: 'u1',
        contact: { phone: '+595981000000' },
        templateData: { n: 1 },
      }),
      'evt-key-0006',
      caller,
    );
    expect(result.channels[0]).toMatchObject({ channel: 'sms', status: 'failed' });
    expect(result.channels[1]).toMatchObject({ channel: 'inbox', status: 'sent' });
  });

  it('las plantillas de seguridad por defecto existen (es/en) para el evento de dispositivo nuevo', () => {
    const keys = SEED_TEMPLATES.filter((t) => t.key === 'security-new-device').map(
      (t) => `${t.channel}/${t.locale}`,
    );
    expect(keys.sort()).toEqual(['email/en', 'email/es', 'inbox/en', 'inbox/es']);
  });
});

describe('arranque con SEED_DEFAULT_TEMPLATES=true', () => {
  it('siembra plantillas y catálogo de seguridad y ambos eventos se entregan por email e inbox', async () => {
    const s = buildServices({ SEED_DEFAULT_TEMPLATES: 'true' });
    await s.templates.onApplicationBootstrap();
    await s.eventService.onApplicationBootstrap();
    const keys = (await s.eventService.list()).map((e) => e.key).sort();
    expect(keys).toEqual(['security.new-device', 'security.password-changed']);
    for (const [eventKey, templateData] of [
      ['security.new-device', { device: 'Chrome', when: 'ahora' }],
      ['security.password-changed', {}],
    ] as const) {
      const result = await s.eventService.notifyUser(
        notifyEventSchema.parse({
          eventKey,
          userId: 'u1',
          contact: { email: 'u1@example.test' },
          templateData,
        }),
        `seed-${eventKey}`,
        caller,
      );
      expect(result.channels.map((c) => [c.channel, c.status])).toEqual([
        ['email', 'sent'],
        ['inbox', 'sent'],
      ]);
    }
    expect(s.emailA.sent).toHaveLength(2);
    expect((await s.notifications.list('u1', {})).items).toHaveLength(2);
  });

  it('con SEED_DEFAULT_TEMPLATES=false no hay plantillas pero el catálogo sí se siembra', async () => {
    const s = buildServices({ SEED_DEFAULT_TEMPLATES: 'false' });
    await s.templates.onApplicationBootstrap();
    await s.eventService.onApplicationBootstrap();
    expect(s.repo.templates).toHaveLength(0);
    expect(await s.eventService.list()).toHaveLength(2);
  });
});

describe('preferencias de canal', () => {
  it('lista con bloqueo en los obligatorios y persiste los cambios', async () => {
    const { s } = await setup();
    const before = await s.preferences.get('u1');
    const sec = before.items.find((i) => i.eventKey === 'security.new-device');
    expect(sec).toMatchObject({ mandatory: true });
    expect(sec?.channels.every((c) => c.locked && c.enabled)).toBe(true);
    const after = await s.preferences.set('u1', [
      { eventKey: 'order.shipped', channel: 'sms', enabled: false },
    ]);
    const sms = after.items
      .find((i) => i.eventKey === 'order.shipped')
      ?.channels.find((c) => c.channel === 'sms');
    expect(sms).toEqual({ channel: 'sms', enabled: false, locked: false });
    // las de otro usuario no cambian
    const other = await s.preferences.get('u2');
    expect(
      other.items.find((i) => i.eventKey === 'order.shipped')?.channels.every((c) => c.enabled),
    ).toBe(true);
  });

  it('rechaza desactivar un obligatorio, canales ajenos al evento y eventos desconocidos', async () => {
    const { s } = await setup();
    await expect(
      s.preferences.set('u1', [
        { eventKey: 'security.new-device', channel: 'email', enabled: false },
      ]),
    ).rejects.toThrow(/obligatorio/);
    await expect(
      s.preferences.set('u1', [{ eventKey: 'order.shipped', channel: 'push', enabled: false }]),
    ).rejects.toThrow(/no usa el canal/);
    await expect(
      s.preferences.set('u1', [{ eventKey: 'nada', channel: 'email', enabled: true }]),
    ).rejects.toThrow(/desconocido/);
    expect(s.messaging.prefs.size).toBe(0);
  });
});

describe('detección de dispositivo nuevo', () => {
  const seen = (
    s: Awaited<ReturnType<typeof setup>>['s'],
    fingerprint: string,
    extra: object = {},
  ) =>
    s.devices.seen(
      deviceSeenSchema.parse({
        userId: 'u1',
        fingerprint,
        label: 'Firefox en Linux',
        ip: '203.0.113.77',
        contact: { email: 'u1@example.test' },
        ...extra,
      }),
      caller,
    );

  it('el primer dispositivo no alerta; uno distinto sí, una sola vez, y guarda sólo el hash', async () => {
    const { s } = await setup();
    expect(await seen(s, 'huella-del-primer-equipo')).toEqual({ newDevice: true, alerted: false });
    expect(await seen(s, 'huella-del-primer-equipo')).toEqual({ newDevice: false, alerted: false });
    expect(await seen(s, 'huella-de-otro-equipo-00')).toEqual({ newDevice: true, alerted: true });
    expect(await seen(s, 'huella-de-otro-equipo-00')).toEqual({ newDevice: false, alerted: false });
    expect(s.emailA.sent).toHaveLength(1);
    expect(s.emailA.sent[0]?.text).toContain('Firefox en Linux');
    expect(s.emailA.sent[0]?.text).not.toContain('203.0.113.77');
    const stored = JSON.stringify([...s.messaging.devices.values()]);
    expect(stored).not.toContain('huella-de-otro-equipo-00');
    expect(s.repo.notifications.filter((n) => n.title.includes('Nuevo acceso'))).toHaveLength(1);
  });

  it('DEVICE_ALERT_FIRST_LOGIN alerta desde el primer dispositivo; la retención y el tope purgan', async () => {
    const { s } = await setup({ DEVICE_ALERT_FIRST_LOGIN: 'true', DEVICE_MAX_PER_USER: '2' });
    expect(await seen(s, 'huella-del-primer-equipo')).toEqual({ newDevice: true, alerted: true });
    await seen(s, 'huella-equipo-segundo-0');
    await seen(s, 'huella-equipo-tercero-0');
    expect(s.messaging.devices.get('u1')).toHaveLength(2);
    expect(await s.messaging.purgeDevices(new Date(Date.now() + 1000))).toBe(2);
  });

  it('el hash depende del pepper', async () => {
    const a = buildServices({ DEVICE_FINGERPRINT_PEPPER: 'uno' }).devices.fingerprintHash(
      'f'.repeat(20),
    );
    const b = buildServices({ DEVICE_FINGERPRINT_PEPPER: 'dos' }).devices.fingerprintHash(
      'f'.repeat(20),
    );
    expect(a).not.toBe(b);
  });
});
