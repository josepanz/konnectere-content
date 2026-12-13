import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { PushSubscriptionJson } from '@konnectere/contracts';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  type ChannelKey,
  ContentRepository,
  type Cursor,
  type LayoutInput,
  type LayoutRecord,
  type MessageFilter,
  type MessageRecord,
  type MessageUpdate,
  type NewMessage,
  type NewNotification,
  type NewPushSubscription,
  type NotificationQuery,
  type NotificationRecord,
  type PushSubscriptionRecord,
  type SeverityKey,
  type TemplateInput,
  type TemplatePatch,
  type TemplateRecord,
} from './content.repository.js';

const channelToDb = (c: ChannelKey) => c.toUpperCase() as 'EMAIL' | 'SMS' | 'PUSH' | 'INBOX';
const channelFromDb = (c: string) => c.toLowerCase() as ChannelKey;
const severityToDb = (s: SeverityKey) =>
  s.toUpperCase() as 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
const severityFromDb = (s: string) => s.toLowerCase() as SeverityKey;
const kindToDb = (k: 'webpush' | 'fcm') =>
  (k === 'webpush' ? 'WEBPUSH' : 'FCM') as 'WEBPUSH' | 'FCM';
const kindFromDb = (k: string) => k.toLowerCase() as 'webpush' | 'fcm';

type TemplateRow = Prisma.TemplateGetPayload<object>;
type MessageRow = Prisma.MessageGetPayload<object>;
type NotificationRow = Prisma.NotificationGetPayload<object>;
type PushRow = Prisma.PushSubscriptionGetPayload<object>;

const toTemplate = (r: TemplateRow): TemplateRecord => ({
  ...r,
  channel: channelFromDb(r.channel),
});
const toMessage = (r: MessageRow): MessageRecord => ({ ...r, channel: channelFromDb(r.channel) });
const toNotification = (r: NotificationRow): NotificationRecord => ({
  ...r,
  severity: severityFromDb(r.severity),
  data: (r.data as Record<string, unknown> | null) ?? null,
});
const toPush = (r: PushRow): PushSubscriptionRecord => ({
  ...r,
  kind: kindFromDb(r.kind),
  subscription: (r.subscription as PushSubscriptionJson | null) ?? null,
});

/** Condición de keyset para orden (createdAt desc, id desc). */
const before = (cursor: Cursor) => ({
  OR: [
    { createdAt: { lt: cursor.createdAt } },
    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
  ],
});

@Injectable()
export class PrismaContentRepository extends ContentRepository implements OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor(databaseUrl: string) {
    super();
    this.prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  // ---- layouts ----
  listLayouts(): Promise<LayoutRecord[]> {
    return this.prisma.layout.findMany({ orderBy: { brandId: 'asc' } });
  }
  findLayoutByBrand(brandId: string): Promise<LayoutRecord | null> {
    return this.prisma.layout.findUnique({ where: { brandId } });
  }
  findLayout(id: string): Promise<LayoutRecord | null> {
    return this.prisma.layout.findUnique({ where: { id } });
  }
  async createLayout(input: LayoutInput): Promise<LayoutRecord | null> {
    try {
      return await this.prisma.layout.create({ data: input });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return null;
      throw error;
    }
  }
  async updateLayout(
    id: string,
    patch: Partial<LayoutInput>,
    expectedVersion?: number,
  ): Promise<LayoutRecord | 'conflict' | null> {
    const { count } = await this.prisma.layout.updateMany({
      where: { id, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
      data: { ...patch, version: { increment: 1 } },
    });
    const current = await this.prisma.layout.findUnique({ where: { id } });
    if (count === 0) return current ? 'conflict' : null;
    return current;
  }
  async deleteLayout(id: string): Promise<boolean> {
    const { count } = await this.prisma.layout.deleteMany({ where: { id } });
    return count > 0;
  }

  // ---- templates ----
  async listTemplates(filter: { key?: string; channel?: ChannelKey }): Promise<TemplateRecord[]> {
    const rows = await this.prisma.template.findMany({
      where: {
        ...(filter.key ? { key: filter.key } : {}),
        ...(filter.channel ? { channel: channelToDb(filter.channel) } : {}),
      },
      orderBy: [{ key: 'asc' }, { channel: 'asc' }, { locale: 'asc' }, { version: 'desc' }],
    });
    return rows.map(toTemplate);
  }
  async findTemplate(id: string): Promise<TemplateRecord | null> {
    const row = await this.prisma.template.findUnique({ where: { id } });
    return row ? toTemplate(row) : null;
  }
  async findActiveTemplate(
    key: string,
    channel: ChannelKey,
    locale: string,
  ): Promise<TemplateRecord | null> {
    const row = await this.prisma.template.findFirst({
      where: { key, channel: channelToDb(channel), locale, active: true },
      orderBy: { version: 'desc' },
    });
    return row ? toTemplate(row) : null;
  }
  async createTemplate(input: TemplateInput): Promise<TemplateRecord> {
    const where = { key: input.key, channel: channelToDb(input.channel), locale: input.locale };
    const row = await this.prisma.$transaction(async (tx) => {
      const last = await tx.template.aggregate({ where, _max: { version: true } });
      return tx.template.create({
        data: {
          ...where,
          subject: input.subject ?? null,
          bodyHtml: input.bodyHtml ?? null,
          bodyText: input.bodyText,
          active: input.active ?? true,
          version: (last._max.version ?? 0) + 1,
        },
      });
    });
    return toTemplate(row);
  }
  async updateTemplate(id: string, patch: TemplatePatch): Promise<TemplateRecord | null> {
    try {
      return toTemplate(await this.prisma.template.update({ where: { id }, data: patch }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')
        return null;
      throw error;
    }
  }
  async deleteTemplate(id: string): Promise<boolean> {
    const { count } = await this.prisma.template.deleteMany({ where: { id } });
    return count > 0;
  }

  // ---- ledger ----
  async findMessageByKey(callerId: string, idempotencyKey: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({
      where: { callerId_idempotencyKey: { callerId, idempotencyKey } },
    });
    return row ? toMessage(row) : null;
  }
  async createMessage(input: NewMessage): Promise<{ record: MessageRecord; created: boolean }> {
    try {
      const row = await this.prisma.message.create({
        data: { ...input, channel: channelToDb(input.channel) },
      });
      return { record: toMessage(row), created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.findMessageByKey(input.callerId, input.idempotencyKey);
        if (existing) return { record: existing, created: false };
      }
      throw error;
    }
  }
  async updateMessage(id: string, patch: MessageUpdate): Promise<MessageRecord> {
    return toMessage(await this.prisma.message.update({ where: { id }, data: patch }));
  }
  async findMessage(id: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({ where: { id } });
    return row ? toMessage(row) : null;
  }
  async listMessages(filter: MessageFilter): Promise<MessageRecord[]> {
    const rows = await this.prisma.message.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.channel ? { channel: channelToDb(filter.channel) } : {}),
        ...(filter.sourceService ? { sourceService: filter.sourceService } : {}),
        ...(filter.reference ? { userReference: filter.reference } : {}),
        ...(filter.from || filter.to
          ? {
              createdAt: {
                ...(filter.from ? { gte: filter.from } : {}),
                ...(filter.to ? { lte: filter.to } : {}),
              },
            }
          : {}),
        ...(filter.cursor ? before(filter.cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit,
    });
    return rows.map(toMessage);
  }
  async purgeExpiredContent(now: Date): Promise<number> {
    const { count } = await this.prisma.message.updateMany({
      where: { contentExpiresAt: { lte: now }, contentEnc: { not: null } },
      data: { contentEnc: null, contentKeyId: null, contentExpiresAt: null },
    });
    return count;
  }

  // ---- notificaciones ----
  async createNotifications(items: readonly NewNotification[]): Promise<NotificationRecord[]> {
    const rows = await this.prisma.$transaction(
      items.map((item) =>
        this.prisma.notification.create({
          data: {
            ...item,
            severity: severityToDb(item.severity),
            data: (item.data ?? undefined) as Prisma.InputJsonValue | undefined,
          },
        }),
      ),
    );
    return rows.map(toNotification);
  }
  async listNotifications(query: NotificationQuery): Promise<NotificationRecord[]> {
    const rows = await this.prisma.notification.findMany({
      where: {
        userId: query.userId,
        ...(query.unreadOnly ? { readAt: null } : {}),
        ...(query.cursor ? before(query.cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    return rows.map(toNotification);
  }
  countUnread(userId: string): Promise<number> {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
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
  async addPushSubscription(input: NewPushSubscription): Promise<PushSubscriptionRecord> {
    const data = {
      userId: input.userId,
      kind: kindToDb(input.kind),
      target: input.target,
      subscription: (input.subscription ?? undefined) as Prisma.InputJsonValue | undefined,
    };
    const row = await this.prisma.pushSubscription.upsert({
      where: { userId_target: { userId: input.userId, target: input.target } },
      create: data,
      update: { kind: data.kind, subscription: data.subscription },
    });
    return toPush(row);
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
  async touchUser(userId: string, permissions: readonly string[]): Promise<void> {
    await this.prisma.knownUser.upsert({
      where: { userId },
      create: { userId, permissions: [...permissions] },
      update: { permissions: [...permissions], lastSeenAt: new Date() },
    });
  }
  async findUserIdsByPermission(permission: string): Promise<string[]> {
    const rows = await this.prisma.knownUser.findMany({
      where: { permissions: { hasSome: [permission, 'platform:admin'] } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  // ---- locks ----
  async tryWithAdvisoryLock(lockId: number, fn: () => Promise<void>): Promise<boolean> {
    // pg_try_advisory_xact_lock: el lock vive lo que la transacción y se libera solo ante un corte.
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { locked: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(${lockId}) AS locked`;
        if (!rows[0]?.locked) return false;
        await fn();
        return true;
      },
      { timeout: 10 * 60_000, maxWait: 5_000 },
    );
  }
}
