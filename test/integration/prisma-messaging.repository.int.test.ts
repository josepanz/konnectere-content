import { afterAll, describe, expect, it } from 'vitest';
import { PrismaContentRepository } from '../../src/repository/prisma-content.repository.js';
import { PrismaMessagingRepository } from '../../src/repository/prisma-messaging.repository.js';
import type { ContentFields } from '../../src/repository/messaging.repository.js';

// Requiere Postgres con las migraciones aplicadas: TEST_DATABASE_URL=postgresql://... pnpm test:integration
const url = process.env.TEST_DATABASE_URL;
const run = `itm-${Date.now()}`;

const content = (title: string): ContentFields => ({
  title,
  body: 'cuerpo',
  severity: 'info',
  link: null,
  actionLabel: 'Ver',
  actionUrl: '/x',
  imageKey: null,
  targetType: 'UNIT',
  selectors: [{ unit: 'a', tenant: 't1' }],
  permission: null,
  expireAt: null,
});

describe.skipIf(!url)('PrismaMessagingRepository (Postgres real)', () => {
  const content_ = new PrismaContentRepository(url as string);
  const repo = new PrismaMessagingRepository(content_.prisma);
  afterAll(() => content_.onModuleDestroy());

  it('broadcast: alta, versión, reclamo atómico, cierre, baja lógica y reencolado', async () => {
    const past = new Date(Date.now() - 1000);
    const b = await repo.createBroadcast({
      ...content(`${run}-b`),
      category: 'general',
      publishAt: past,
      createdBy: 'admin',
    });
    expect(b).toMatchObject({
      status: 'SCHEDULED',
      version: 1,
      createdBy: 'admin',
      selectors: [{ unit: 'a', tenant: 't1' }],
    });
    expect(await repo.listDueBroadcastIds(new Date(), 100)).toContain(b.id);
    expect(await repo.updateBroadcast(b.id, { title: 'x' }, 9, 'otro')).toBe('conflict');
    const up = await repo.updateBroadcast(
      b.id,
      { title: 'nuevo', severity: 'warning', selectors: [{ user: 'u' }] },
      1,
      'otro',
    );
    expect(up).toMatchObject({
      title: 'nuevo',
      severity: 'warning',
      version: 2,
      updatedBy: 'otro',
      selectors: [{ user: 'u' }],
    });
    expect(
      await repo.updateBroadcast('00000000-0000-7000-8000-000000000000', {}, 1, 'x'),
    ).toBeNull();
    const claims = await Promise.all([
      repo.claimBroadcast(b.id, new Date()),
      repo.claimBroadcast(b.id, new Date()),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await repo.finishBroadcast(b.id, {
      status: 'SENT',
      recipients: 3,
      messageId: null,
      sentAt: new Date(),
    });
    expect(await repo.findBroadcast(b.id)).toMatchObject({ status: 'SENT', recipients: 3 });
    const stuck = await repo.createBroadcast({
      ...content(`${run}-s`),
      category: 'general',
      publishAt: past,
      createdBy: 'a',
    });
    await repo.claimBroadcast(stuck.id, new Date());
    expect(await repo.requeueStuckBroadcasts(new Date(Date.now() + 60_000))).toBeGreaterThanOrEqual(
      1,
    );
    expect((await repo.findBroadcast(stuck.id))?.status).toBe('SCHEDULED');
    const deleted = await repo.softDeleteBroadcast(b.id, 2, 'borrador');
    expect(deleted).toMatchObject({ deletedBy: 'borrador' });
    expect((await repo.listBroadcasts({ limit: 50 })).some((x) => x.id === b.id)).toBe(false);
    expect(
      (await repo.listBroadcasts({ limit: 50, includeDeleted: true })).some((x) => x.id === b.id),
    ).toBe(true);
    expect((await repo.listBroadcasts({ limit: 50, q: `${run}-S` })).map((x) => x.id)).toEqual([
      stuck.id,
    ]);
  });

  it('notificaciones de broadcast: idempotentes por usuario, ocultas y con vencimiento', async () => {
    const bid = (
      await repo.createBroadcast({
        ...content(`${run}-n`),
        category: 'general',
        publishAt: new Date(),
        createdBy: 'a',
      })
    ).id;
    const item = (userId: string) => ({
      userId,
      title: 't',
      body: 'b',
      category: 'general',
      severity: 'info' as const,
      link: null,
      data: null,
      messageId: null,
      broadcastId: bid,
      actionLabel: 'Ver',
      actionUrl: '/x',
      imageKey: null,
      expireAt: null,
    });
    const u1 = `${run}-u1`;
    expect(await content_.createBroadcastNotifications([item(u1), item(`${run}-u2`)])).toHaveLength(
      2,
    );
    expect(await content_.createBroadcastNotifications([item(u1), item(`${run}-u3`)])).toHaveLength(
      1,
    );
    expect(await content_.countUnread(u1)).toBe(1);
    expect(
      await content_.listNotifications({ userId: u1, unreadOnly: false, limit: 10 }),
    ).toMatchObject([{ actionLabel: 'Ver', broadcastId: bid }]);
    await content_.setBroadcastHidden(bid, true);
    expect(await content_.countUnread(u1)).toBe(0);
    expect(await content_.listNotifications({ userId: u1, unreadOnly: false, limit: 10 })).toEqual(
      [],
    );
    await content_.setBroadcastHidden(bid, false);
    await content_.setBroadcastExpiry(bid, new Date(Date.now() + 60_000));
    expect(await content_.countUnread(u1)).toBe(1);
    expect(await content_.countUnread(u1, new Date(Date.now() + 120_000))).toBe(0);
    expect(await content_.broadcastStats(bid)).toEqual({ delivered: 3, read: 0 });
    expect(await content_.deleteBroadcastNotifications(bid)).toBe(3);
  });

  it('anuncios: ventana, orden, tope diario atómico', async () => {
    const a = await repo.createAnnouncement({
      ...content(`${run}-a`),
      priority: 5,
      dailyCap: 2,
      publishAt: null,
      createdBy: 'a',
    });
    const live = await repo.listLiveAnnouncements(new Date());
    expect(live.some((x) => x.id === a.id)).toBe(true);
    expect((await repo.listLiveAnnouncements(new Date(Date.now()))).every((x) => x.active)).toBe(
      true,
    );
    const user = `${run}-v`;
    const day = '2026-12-13';
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => repo.recordAnnouncementView(a.id, user, day, 2)),
    );
    expect(results.filter((r) => !r.capped)).toHaveLength(2);
    expect((await repo.announcementViews(user, day)).get(a.id)).toBe(2);
    expect((await repo.announcementViews(user, '2026-12-14')).size).toBe(0);
    expect(await repo.updateAnnouncement(a.id, { active: false }, 1, 'x')).toMatchObject({
      active: false,
      version: 2,
    });
    expect((await repo.listLiveAnnouncements(new Date())).some((x) => x.id === a.id)).toBe(false);
  });

  it('eventos, preferencias y dispositivos', async () => {
    const key = `${run}.evt`;
    const e = await repo.createEvent({
      key,
      name: 'E',
      description: '',
      category: 'system',
      severity: 'info',
      mandatory: false,
      defaultChannels: ['email', 'inbox'],
      templates: { email: 'x' },
      active: true,
      createdBy: 'a',
    });
    expect(e).toMatchObject({
      key,
      defaultChannels: ['email', 'inbox'],
      templates: { email: 'x' },
      version: 1,
    });
    expect(
      await repo.createEvent({
        key,
        name: 'dup',
        description: '',
        category: 'system',
        severity: 'info',
        mandatory: false,
        defaultChannels: ['inbox'],
        templates: {},
        active: true,
        createdBy: 'a',
      }),
    ).toBeNull();
    const id = e?.id as string;
    expect(await repo.updateEvent(id, { name: 'E2', defaultChannels: ['sms'] }, 5, 'b')).toBe(
      'conflict',
    );
    expect(
      await repo.updateEvent(id, { name: 'E2', defaultChannels: ['sms'] }, 1, 'b'),
    ).toMatchObject({ name: 'E2', defaultChannels: ['sms'], version: 2, updatedBy: 'b' });
    expect((await repo.findEventByKey(key))?.id).toBe(id);

    const user = `${run}-p`;
    await repo.setPreferences(user, [{ eventKey: key, channel: 'sms', enabled: false }]);
    await repo.setPreferences(user, [
      { eventKey: key, channel: 'sms', enabled: true },
      { eventKey: key, channel: 'email', enabled: false },
    ]);
    expect(
      (await repo.listPreferences(user)).sort((x, y) => x.channel.localeCompare(y.channel)),
    ).toEqual([
      { eventKey: key, channel: 'email', enabled: false },
      { eventKey: key, channel: 'sms', enabled: true },
    ]);
    expect(await repo.deleteEvent(id)).toBe(true);

    expect(await repo.touchDevice(user, 'h1', 'uno', 2)).toEqual({ isNew: true, knownBefore: 0 });
    expect(await repo.touchDevice(user, 'h1', 'uno', 2)).toEqual({ isNew: false, knownBefore: 1 });
    expect(await repo.touchDevice(user, 'h2', 'dos', 2)).toEqual({ isNew: true, knownBefore: 1 });
    expect(await repo.touchDevice(user, 'h3', 'tres', 2)).toEqual({ isNew: true, knownBefore: 2 });
    expect(await repo.purgeDevices(new Date(Date.now() + 60_000))).toBeGreaterThanOrEqual(2);
  });

  it('push compartido invalida al dueño anterior; filtros de baja; atributos y selectores', async () => {
    const target = `https://push.example.test/${run}`;
    const sub = (userId: string, extra: object = {}) => ({
      userId,
      kind: 'webpush' as const,
      target,
      subscription: null,
      ...extra,
    });
    const ana = `${run}-ana`;
    const beto = `${run}-beto`;
    expect(
      (await content_.addPushSubscription(sub(ana, { sessionHash: 'S1', deviceId: 'dev-1' })))
        .invalidated,
    ).toBe(0);
    expect((await content_.addPushSubscription(sub(beto))).invalidated).toBe(1);
    expect(await content_.listPushSubscriptions([ana])).toEqual([]);
    expect(
      (await content_.addPushSubscription(sub(beto, { sessionHash: 'S2' }))).record,
    ).toMatchObject({ sessionHash: 'S2' });
    expect(await content_.removePushSubscriptionsWhere(beto, {})).toBe(0);
    expect(await content_.removePushSubscriptionsWhere(beto, { sessionHash: 'S2' })).toBe(1);
    await content_.addPushSubscription(sub(ana));
    expect(await content_.removeAllPushSubscriptions(ana)).toBe(1);

    await content_.touchUser(ana, []);
    await content_.touchUser(beto, ['x:y.z']);
    await content_.setUserAttributes([
      { userId: ana, tenantId: `${run}-t1`, groupId: 'g', unitId: 'a' },
      { userId: beto, tenantId: `${run}-t1`, unitId: 'b' },
    ]);
    await content_.setUserAttributes([{ userId: beto, groupId: null }]);
    expect(await content_.getUserContext(beto)).toMatchObject({
      tenantId: `${run}-t1`,
      groupId: null,
      unitId: 'b',
      permissions: ['x:y.z'],
    });
    const byTenant = await content_.findUserIdsBySelectors([{ tenant: `${run}-t1` }], 100);
    expect(byTenant.sort()).toEqual([ana, beto].sort());
    expect(
      await content_.findUserIdsBySelectors([{ tenant: `${run}-t1`, unit: 'a' }], 100),
    ).toEqual([ana]);
    expect(await content_.findUserIdsBySelectors([{ user: beto }], 100)).toEqual([beto]);
    expect(await content_.findUserIdsBySelectors([], 100)).toEqual([]);
    expect((await content_.findUserIdsBySelectors(null, 3)).length).toBeLessThanOrEqual(3);
  });

  it('estado de entrega: SMS pendientes por intervalo y búsqueda por id del proveedor', async () => {
    const { record } = await content_.createMessage({
      channel: 'sms',
      callerId: run,
      idempotencyKey: `${run}-sms`,
      sourceService: 's',
      userReference: null,
      requestId: null,
      recipient: null,
      templateKey: null,
      contentHash: 'h',
      contentPolicy: 'NONE',
    });
    await content_.updateMessage(record.id, {
      status: 'ACCEPTED',
      provider: 'sms',
      providerMessageId: `${run}-pm`,
      deliveryState: 'PENDING',
    });
    const filter = {
      since: new Date(Date.now() - 3_600_000),
      checkedBefore: new Date(),
      limit: 500,
    };
    expect((await content_.listSmsAwaitingStatus(filter)).some((m) => m.id === record.id)).toBe(
      true,
    );
    await content_.updateMessage(record.id, { deliveryCheckedAt: new Date() });
    expect(
      (
        await content_.listSmsAwaitingStatus({
          ...filter,
          checkedBefore: new Date(Date.now() - 60_000),
        })
      ).some((m) => m.id === record.id),
    ).toBe(false);
    expect((await content_.findMessageByProviderId(`${run}-pm`))?.id).toBe(record.id);
    await content_.updateMessage(record.id, {
      deliveryState: 'DELIVERED',
      deliveredAt: new Date(),
    });
    expect((await content_.findMessage(record.id))?.deliveryState).toBe('DELIVERED');
  });
});
