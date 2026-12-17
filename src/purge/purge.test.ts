import { SchedulerRegistry } from '@nestjs/schedule';
import { describe, expect, it } from 'vitest';
import { buildServices } from '../../test/support/services.js';
import { PURGE_LOCK_ID, PurgeService } from './purge.service.js';

const DAY = 86_400_000;

async function setup(extraEnv: Record<string, string> = {}) {
  const s = buildServices(extraEnv);
  const scheduler = new SchedulerRegistry();
  const purge = new PurgeService(s.repo, s.messaging, scheduler, s.cfg);
  const base = {
    channel: 'email' as const,
    callerId: 'crm',
    sourceService: 'crm',
    userReference: null,
    requestId: null,
    recipient: null,
    templateKey: null,
    contentHash: 'h',
    contentPolicy: 'AUDIT' as const,
  };
  const { record: expired } = await s.repo.createMessage({ ...base, idempotencyKey: 'k-expired' });
  const { record: fresh } = await s.repo.createMessage({ ...base, idempotencyKey: 'k-fresh' });
  await s.repo.updateMessage(expired.id, {
    contentEnc: 'x',
    contentKeyId: 'k1',
    contentExpiresAt: new Date(Date.now() - DAY),
  });
  await s.repo.updateMessage(fresh.id, {
    contentEnc: 'y',
    contentKeyId: 'k1',
    contentExpiresAt: new Date(Date.now() + DAY),
  });
  return { s, purge, scheduler, expired, fresh };
}

describe('PurgeService', () => {
  it('borra contenido AUDIT vencido (conserva la fila) y notificaciones leídas viejas', async () => {
    const { s, purge } = await setup({ NOTIFICATION_READ_RETENTION_DAYS: '30' });
    const [oldRead, recentRead, unread] = await s.repo.createNotifications(
      ['a', 'b', 'c'].map((t) => ({
        userId: 'u',
        title: t,
        body: 'b',
        category: 'c',
        severity: 'info' as const,
        link: null,
        data: null,
        messageId: null,
      })),
    );
    await s.repo.markRead('u', oldRead?.id as string, new Date(Date.now() - 40 * DAY));
    await s.repo.markRead('u', recentRead?.id as string, new Date(Date.now() - 5 * DAY));
    const report = await purge.run();
    expect(report).toEqual({
      ran: true,
      expiredContent: 1,
      readNotifications: 1,
      devices: 0,
      emissions: 0,
      throttles: 0,
    });
    expect(s.repo.messages).toHaveLength(2);
    expect(s.repo.messages.find((m) => m.idempotencyKey === 'k-expired')?.contentEnc).toBeNull();
    expect(s.repo.messages.find((m) => m.idempotencyKey === 'k-fresh')?.contentEnc).toBe('y');
    expect(s.repo.notifications.map((n) => n.id).sort()).toEqual(
      [recentRead?.id, unread?.id].sort(),
    );
  });
  it('no corre si otra réplica tiene el advisory lock', async () => {
    const { s, purge, expired } = await setup();
    s.repo.lockHeld = true;
    expect(await purge.run()).toEqual({
      ran: false,
      expiredContent: 0,
      readNotifications: 0,
      devices: 0,
      emissions: 0,
      throttles: 0,
    });
    expect(s.repo.messages.find((m) => m.id === expired.id)?.contentEnc).toBe('x');
    expect(PURGE_LOCK_ID).toBeGreaterThan(0);
  });
  it('dos corridas simultáneas: una sola ejecuta', async () => {
    const { purge } = await setup();
    const [a, b] = await Promise.all([purge.run(), purge.run()]);
    expect([a.ran, b.ran].filter(Boolean)).toHaveLength(1);
  });
  it('programa y detiene el cron según PURGE_ENABLED', async () => {
    const on = await setup({ PURGE_ENABLED: 'true', PURGE_CRON: '0 4 * * *' });
    on.purge.onApplicationBootstrap();
    expect(on.scheduler.doesExist('cron', 'content-purge')).toBe(true);
    on.purge.onModuleDestroy();
    expect(on.scheduler.doesExist('cron', 'content-purge')).toBe(false);
    const off = await setup({ PURGE_ENABLED: 'false' });
    off.purge.onApplicationBootstrap();
    expect(off.scheduler.doesExist('cron', 'content-purge')).toBe(false);
  });
});
