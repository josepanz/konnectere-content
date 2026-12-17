import { Prisma } from '../generated/prisma/client.js';
import {
  type KnownUserSummary,
  type MessageRecord,
  type NewNotification,
  type NewPushSubscription,
  type NotificationQuery,
  type NotificationRecord,
  type PushSubscriptionFilter,
  type PushSubscriptionRecord,
  type UserAttributes,
  type UserContext,
  type UserSelector,
} from './content.repository.js';
import { PrismaBase } from './prisma-base.js';
import {
  before,
  kindToDb,
  severityToDb,
  toMessage,
  toNotification,
  toPush,
} from './prisma-mappers.js';

const notificationData = (item: NewNotification) => ({
  ...item,
  severity: severityToDb(item.severity),
  data: (item.data ?? undefined) as Prisma.InputJsonValue | undefined,
});

/** Notificaciones visibles: no ocultas por su broadcast y sin vencer. */
const visibleFor = (userId: string, now: Date = new Date()) => ({
  userId,
  hidden: false,
  OR: [{ expireAt: null }, { expireAt: { gt: now } }],
});

/** Conjunción de los atributos presentes del selector. */
const selectorWhere = (s: UserSelector) =>
  s.user
    ? { userId: s.user }
    : {
        ...(s.tenant ? { tenantId: s.tenant } : {}),
        ...(s.group ? { groupId: s.group } : {}),
        ...(s.unit ? { unitId: s.unit } : {}),
      };

/** Notificaciones, push, usuarios vistos y estado de entrega. */
export abstract class PrismaDeliveryRepository extends PrismaBase {
  // ---- notificaciones ----
  async createNotifications(items: readonly NewNotification[]): Promise<NotificationRecord[]> {
    const rows = await this.prisma.$transaction(
      items.map((item) => this.prisma.notification.create({ data: notificationData(item) })),
    );
    return rows.map(toNotification);
  }
  async createBroadcastNotifications(
    items: readonly NewNotification[],
  ): Promise<NotificationRecord[]> {
    if (items.length === 0) return [];
    const rows = await this.prisma.notification.createManyAndReturn({
      data: items.map(notificationData),
      skipDuplicates: true,
    });
    return rows.map(toNotification);
  }
  async listNotifications(query: NotificationQuery): Promise<NotificationRecord[]> {
    const rows = await this.prisma.notification.findMany({
      where: {
        ...visibleFor(query.userId, query.now),
        ...(query.unreadOnly ? { readAt: null } : {}),
        ...(query.cursor ? before(query.cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    return rows.map(toNotification);
  }
  countUnread(userId: string, now?: Date): Promise<number> {
    return this.prisma.notification.count({ where: { ...visibleFor(userId, now), readAt: null } });
  }
  async listBroadcastRecipients(broadcastId: string): Promise<string[]> {
    const rows = await this.prisma.notification.findMany({
      where: { broadcastId },
      select: { userId: true },
      distinct: ['userId'],
    });
    return rows.map((r) => r.userId);
  }
  async setBroadcastHidden(broadcastId: string, hidden: boolean): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({
      where: { broadcastId },
      data: { hidden },
    });
    return count;
  }
  async setBroadcastExpiry(broadcastId: string, expireAt: Date | null): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({
      where: { broadcastId },
      data: { expireAt },
    });
    return count;
  }
  async deleteBroadcastNotifications(broadcastId: string): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({ where: { broadcastId } });
    return count;
  }
  async broadcastStats(broadcastId: string): Promise<{ delivered: number; read: number }> {
    const [delivered, read] = await Promise.all([
      this.prisma.notification.count({ where: { broadcastId } }),
      this.prisma.notification.count({ where: { broadcastId, readAt: { not: null } } }),
    ]);
    return { delivered, read };
  }
  async markRead(userId: string, id: string, at: Date): Promise<boolean> {
    const found = await this.prisma.notification.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!found) return false;
    await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: at },
    });
    return true;
  }
  async markAllRead(userId: string, at: Date): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: at },
    });
    return count;
  }
  async deleteNotification(userId: string, id: string): Promise<boolean> {
    const { count } = await this.prisma.notification.deleteMany({ where: { id, userId } });
    return count > 0;
  }
  async purgeReadNotifications(before: Date): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: { readAt: { lt: before } },
    });
    return count;
  }

  // ---- push ----
  async addPushSubscription(
    input: NewPushSubscription,
  ): Promise<{ record: PushSubscriptionRecord; invalidated: number }> {
    const data = {
      userId: input.userId,
      kind: kindToDb(input.kind),
      target: input.target,
      subscription: (input.subscription ?? undefined) as Prisma.InputJsonValue | undefined,
      sessionHash: input.sessionHash ?? null,
      deviceId: input.deviceId ?? null,
    };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.pushSubscription.deleteMany({
        where: { target: input.target, userId: { not: input.userId } },
      });
      const row = await tx.pushSubscription.upsert({
        where: { userId_target: { userId: input.userId, target: input.target } },
        create: data,
        update: {
          kind: data.kind,
          subscription: data.subscription,
          sessionHash: data.sessionHash,
          deviceId: data.deviceId,
        },
      });
      return { record: toPush(row), invalidated: count };
    });
  }
  async removePushSubscriptionsWhere(
    userId: string,
    filter: PushSubscriptionFilter,
  ): Promise<number> {
    const any = [
      ...(filter.sessionHash ? [{ sessionHash: filter.sessionHash }] : []),
      ...(filter.deviceId ? [{ deviceId: filter.deviceId }] : []),
      ...(filter.target ? [{ target: filter.target }] : []),
    ];
    if (any.length === 0) return 0;
    const { count } = await this.prisma.pushSubscription.deleteMany({
      where: { userId, OR: any },
    });
    return count;
  }
  async removeAllPushSubscriptions(userId: string): Promise<number> {
    const { count } = await this.prisma.pushSubscription.deleteMany({ where: { userId } });
    return count;
  }
  async removePushSubscription(userId: string, id: string): Promise<boolean> {
    const { count } = await this.prisma.pushSubscription.deleteMany({ where: { id, userId } });
    return count > 0;
  }
  async removePushSubscriptionsByIds(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.pushSubscription.deleteMany({ where: { id: { in: [...ids] } } });
  }
  async listPushSubscriptions(userIds: readonly string[]): Promise<PushSubscriptionRecord[]> {
    const rows = await this.prisma.pushSubscription.findMany({
      where: { userId: { in: [...userIds] } },
    });
    return rows.map(toPush);
  }

  // ---- usuarios vistos ----
  async touchUser(
    userId: string,
    permissions: readonly string[],
    username?: string | null,
  ): Promise<void> {
    const name = username ? { username: username.slice(0, 200) } : {};
    await this.prisma.knownUser.upsert({
      where: { userId },
      create: { userId, permissions: [...permissions], ...name },
      update: { permissions: [...permissions], lastSeenAt: new Date(), ...name },
    });
  }
  async searchKnownUsers(q: string | undefined, limit: number): Promise<KnownUserSummary[]> {
    const term = q?.trim();
    return this.prisma.knownUser.findMany({
      where: term
        ? {
            OR: [
              { userId: { contains: term, mode: 'insensitive' } },
              { username: { contains: term, mode: 'insensitive' } },
            ],
          }
        : {},
      select: {
        userId: true,
        username: true,
        tenantId: true,
        groupId: true,
        unitId: true,
        lastSeenAt: true,
      },
      orderBy: [{ lastSeenAt: 'desc' }, { userId: 'asc' }],
      take: limit,
    });
  }
  async listKnownPermissions(): Promise<string[]> {
    const rows = await this.prisma.knownUser.findMany({
      select: { permissions: true },
      distinct: ['permissions'],
      take: 5000,
    });
    return [...new Set(rows.flatMap((r) => r.permissions))].sort();
  }
  async findUserIdsByPermission(permission: string): Promise<string[]> {
    const rows = await this.prisma.knownUser.findMany({
      where: { permissions: { hasSome: [permission, 'platform:admin'] } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  async setUserAttributes(
    items: readonly ({ userId: string } & UserAttributes)[],
  ): Promise<number> {
    let count = 0;
    for (const { userId, ...attrs } of items) {
      const data = {
        ...(attrs.tenantId !== undefined ? { tenantId: attrs.tenantId } : {}),
        ...(attrs.groupId !== undefined ? { groupId: attrs.groupId } : {}),
        ...(attrs.unitId !== undefined ? { unitId: attrs.unitId } : {}),
      };
      await this.prisma.knownUser.upsert({
        where: { userId },
        create: { userId, permissions: [], ...data },
        update: data,
      });
      count += 1;
    }
    return count;
  }
  async getUserContext(userId: string): Promise<UserContext | null> {
    const row = await this.prisma.knownUser.findUnique({ where: { userId } });
    return row
      ? {
          userId,
          permissions: row.permissions,
          tenantId: row.tenantId,
          groupId: row.groupId,
          unitId: row.unitId,
        }
      : null;
  }
  async findUserIdsBySelectors(
    selectors: readonly UserSelector[] | null,
    limit: number,
  ): Promise<string[]> {
    const where = selectors === null ? {} : { OR: selectors.map(selectorWhere) };
    if (selectors !== null && selectors.length === 0) return [];
    const rows = await this.prisma.knownUser.findMany({
      where,
      select: { userId: true },
      take: limit,
      orderBy: { userId: 'asc' },
    });
    return rows.map((r) => r.userId);
  }

  // ---- estado de entrega (SMS) ----
  async listSmsAwaitingStatus(filter: {
    since: Date;
    checkedBefore: Date;
    limit: number;
  }): Promise<MessageRecord[]> {
    const rows = await this.prisma.message.findMany({
      where: {
        channel: 'SMS',
        status: 'ACCEPTED',
        deliveryState: 'PENDING',
        providerMessageId: { not: null },
        createdAt: { gte: filter.since },
        OR: [{ deliveryCheckedAt: null }, { deliveryCheckedAt: { lt: filter.checkedBefore } }],
      },
      orderBy: { createdAt: 'asc' },
      take: filter.limit,
    });
    return rows.map(toMessage);
  }
  async findMessageByProviderId(providerMessageId: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findFirst({ where: { providerMessageId } });
    return row ? toMessage(row) : null;
  }
}
