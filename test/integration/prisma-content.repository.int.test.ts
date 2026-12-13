import { afterAll, describe, expect, it } from 'vitest';
import { PrismaContentRepository } from '../../src/repository/prisma-content.repository.js';

// Requiere Postgres con la migración aplicada: TEST_DATABASE_URL=postgresql://... pnpm test:integration
const url = process.env.TEST_DATABASE_URL;
const run = `it-${Date.now()}`;

describe.skipIf(!url)('PrismaContentRepository (Postgres real)', () => {
  const repo = new PrismaContentRepository(url as string);
  afterAll(() => repo.onModuleDestroy());

  it('ping, layouts y plantillas versionadas', async () => {
    await repo.ping();
    const layout = await repo.createLayout({
      brandId: run,
      name: 'IT',
      headerHtml: '',
      footerHtml: '',
      primaryColor: '#111111',
      backgroundColor: '#ffffff',
      textColor: '#000000',
    });
    if (!layout) throw new Error('layout no creado');
    expect(layout.version).toBe(1);
    expect(await repo.createLayout({ ...layout, name: 'dup' })).toBeNull();
    expect(await repo.updateLayout(layout.id, { name: 'IT2' }, 7)).toBe('conflict');
    const bumped = await repo.updateLayout(layout.id, { name: 'IT2' }, 1);
    expect(bumped).toMatchObject({ name: 'IT2', version: 2 });
    expect(await repo.updateLayout('00000000-0000-7000-8000-000000000000', {}, 1)).toBeNull();
    expect((await repo.findLayoutByBrand(run))?.name).toBe('IT2');
    const edited = await repo.updateLayout(layout.id, { footerHtml: 'x' });
    expect(edited).toMatchObject({ footerHtml: 'x', version: 3 });
    const v1 = await repo.createTemplate({
      key: run,
      channel: 'email',
      locale: 'es',
      subject: 's',
      bodyText: 'a',
    });
    const v2 = await repo.createTemplate({
      key: run,
      channel: 'email',
      locale: 'es',
      subject: 's',
      bodyText: 'b',
    });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    expect((await repo.findActiveTemplate(run, 'email', 'es'))?.id).toBe(v2.id);
    await repo.updateTemplate(v2.id, { active: false });
    expect((await repo.findActiveTemplate(run, 'email', 'es'))?.id).toBe(v1.id);
    expect(await repo.deleteTemplate(v1.id)).toBe(true);
    expect(await repo.deleteTemplate(v2.id)).toBe(true);
    expect(await repo.deleteLayout(layout.id)).toBe(true);
  });

  it('ledger: idempotencia por (callerId, clave), listado y purga de contenido', async () => {
    const base = {
      channel: 'email' as const,
      callerId: run,
      sourceService: 'it',
      userReference: null,
      requestId: null,
      recipient: null,
      templateKey: null,
      contentHash: 'h',
      contentPolicy: 'AUDIT' as const,
    };
    const first = await repo.createMessage({ ...base, idempotencyKey: 'k-1' });
    const second = await repo.createMessage({ ...base, idempotencyKey: 'k-1' });
    expect([first.created, second.created]).toEqual([true, false]);
    expect(second.record.id).toBe(first.record.id);
    const updated = await repo.updateMessage(first.record.id, {
      status: 'ACCEPTED',
      provider: 'smtp',
      contentEnc: 'x',
      contentKeyId: 'k',
      contentExpiresAt: new Date(Date.now() - 1000),
    });
    expect(updated.status).toBe('ACCEPTED');
    const listed = await repo.listMessages({ sourceService: 'it', limit: 5 });
    expect(listed.some((m) => m.id === first.record.id)).toBe(true);
    const withRef = await repo.createMessage({
      ...base,
      idempotencyKey: 'k-ref',
      userReference: `${run}-ref`,
    });
    const byRef = await repo.listMessages({ reference: `${run}-ref`, limit: 5 });
    expect(byRef.map((m) => m.id)).toEqual([withRef.record.id]);
    expect(await repo.listMessages({ reference: `${run}-nadie`, limit: 5 })).toEqual([]);
    expect(await repo.purgeExpiredContent(new Date())).toBeGreaterThanOrEqual(1);
    expect((await repo.findMessage(first.record.id))?.contentEnc).toBeNull();
  });

  it('notificaciones: cursor, no leídas, leer, borrar y purga', async () => {
    const user = `${run}-u`;
    const mk = (title: string) => ({
      userId: user,
      title,
      body: 'b',
      category: 'c',
      severity: 'warning' as const,
      link: null,
      data: { a: 1 },
      messageId: null,
    });
    const [a, b, c] = await repo.createNotifications([mk('a'), mk('b'), mk('c')]);
    const page = await repo.listNotifications({ userId: user, unreadOnly: false, limit: 2 });
    expect(page).toHaveLength(2);
    const rest = await repo.listNotifications({
      userId: user,
      unreadOnly: false,
      limit: 5,
      cursor: {
        createdAt: (page[1] as { createdAt: Date }).createdAt,
        id: (page[1] as { id: string }).id,
      },
    });
    expect(rest).toHaveLength(1);
    expect(await repo.countUnread(user)).toBe(3);
    expect(
      await repo.markRead(user, (a as { id: string }).id, new Date(Date.now() - 400 * 86_400_000)),
    ).toBe(true);
    expect(await repo.markRead('otro', (b as { id: string }).id, new Date())).toBe(false);
    expect(await repo.countUnread(user)).toBe(2);
    expect(
      await repo.purgeReadNotifications(new Date(Date.now() - 365 * 86_400_000)),
    ).toBeGreaterThanOrEqual(1);
    expect(await repo.markAllRead(user, new Date())).toBe(2);
    expect(await repo.deleteNotification(user, (c as { id: string }).id)).toBe(true);
    expect(await repo.deleteNotification(user, (b as { id: string }).id)).toBe(true);
  });

  it('suscripciones push, usuarios vistos y advisory lock', async () => {
    const user = `${run}-p`;
    const { record: sub } = await repo.addPushSubscription({
      userId: user,
      kind: 'webpush',
      target: 'https://push.example.test/it',
      subscription: { endpoint: 'https://push.example.test/it' },
    });
    expect(
      (
        await repo.addPushSubscription({
          userId: user,
          kind: 'webpush',
          target: 'https://push.example.test/it',
          subscription: null,
        })
      ).record.id,
    ).toBe(sub.id);
    expect(await repo.listPushSubscriptions([user])).toHaveLength(1);
    expect(await repo.removePushSubscription('otro', sub.id)).toBe(false);
    await repo.removePushSubscriptionsByIds([sub.id]);
    expect(await repo.listPushSubscriptions([user])).toHaveLength(0);

    await repo.touchUser(user, [`${run}:x.y`]);
    expect(await repo.findUserIdsByPermission(`${run}:x.y`)).toContain(user);

    let inner: boolean | undefined;
    const outer = await repo.tryWithAdvisoryLock(424242, async () => {
      inner = await repo.tryWithAdvisoryLock(424242, async () => undefined);
    });
    expect(outer).toBe(true);
    expect(inner).toBe(false);
  });
});
