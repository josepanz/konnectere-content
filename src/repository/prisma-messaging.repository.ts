import { Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import type { ChannelKey } from './content.repository.js';
import {
  type AnnouncementFilter,
  type AnnouncementPatch,
  type AnnouncementRecord,
  type BroadcastFilter,
  type BroadcastPatch,
  type BroadcastRecord,
  type EventPatch,
  type EventRecord,
  MessagingRepository,
  type NewAnnouncement,
  type NewBroadcast,
  type NewEvent,
  type PreferenceRecord,
} from './messaging.repository.js';
import { toMessagingRows } from './prisma-messaging.mappers.js';
import { before, channelFromDb, channelToDb, severityToDb } from './prisma-mappers.js';

const { toAnnouncement, toBroadcast, toEvent, contentData, patchData } = toMessagingRows;

const isCode = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/** Resultado de un update versionado: `conflict` si la versión esperada no coincide, `null` si no existe. */
type Versioned<T> = T | 'conflict' | null;

@Injectable()
export class PrismaMessagingRepository extends MessagingRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  // ---- broadcasts ----
  async createBroadcast(input: NewBroadcast): Promise<BroadcastRecord> {
    const row = await this.prisma.broadcast.create({
      data: {
        ...contentData(input),
        category: input.category,
        publishAt: input.publishAt,
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      },
    });
    return toBroadcast(row);
  }
  async findBroadcast(id: string): Promise<BroadcastRecord | null> {
    const row = await this.prisma.broadcast.findUnique({ where: { id } });
    return row ? toBroadcast(row) : null;
  }
  async listBroadcasts(filter: BroadcastFilter): Promise<BroadcastRecord[]> {
    const rows = await this.prisma.broadcast.findMany({
      where: {
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.active === undefined ? {} : { active: filter.active }),
        ...(filter.q ? { title: { contains: filter.q, mode: 'insensitive' as const } } : {}),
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
    return rows.map(toBroadcast);
  }
  async updateBroadcast(
    id: string,
    patch: BroadcastPatch,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<Versioned<BroadcastRecord>> {
    const data = patchData(patch);
    return this.versioned(
      () =>
        this.prisma.broadcast.updateMany({
          where: { id, deletedAt: null, ...(expectedVersion ? { version: expectedVersion } : {}) },
          data: { ...data, updatedBy: actor, version: { increment: 1 } },
        }),
      () => this.findBroadcast(id),
    );
  }
  softDeleteBroadcast(
    id: string,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<Versioned<BroadcastRecord>> {
    return this.versioned(
      () =>
        this.prisma.broadcast.updateMany({
          where: { id, deletedAt: null, ...(expectedVersion ? { version: expectedVersion } : {}) },
          data: {
            deletedAt: new Date(),
            deletedBy: actor,
            updatedBy: actor,
            version: { increment: 1 },
          },
        }),
      () => this.findBroadcast(id),
    );
  }
  async claimBroadcast(id: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.broadcast.updateMany({
      where: {
        id,
        status: 'SCHEDULED',
        active: true,
        deletedAt: null,
        publishAt: { lte: now },
      },
      data: { status: 'SENDING' },
    });
    return count > 0;
  }
  async listDueBroadcastIds(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.broadcast.findMany({
      where: { status: 'SCHEDULED', active: true, deletedAt: null, publishAt: { lte: now } },
      orderBy: { publishAt: 'asc' },
      select: { id: true },
      take: limit,
    });
    return rows.map((r) => r.id);
  }
  async finishBroadcast(
    id: string,
    result:
      | { status: 'SENT'; recipients: number; messageId: string | null; sentAt: Date }
      | { status: 'FAILED'; error: string },
  ): Promise<void> {
    await this.prisma.broadcast.updateMany({
      where: { id, status: 'SENDING' },
      data:
        result.status === 'SENT'
          ? {
              status: 'SENT',
              recipients: result.recipients,
              messageId: result.messageId,
              sentAt: result.sentAt,
              error: null,
            }
          : { status: 'FAILED', error: result.error.slice(0, 500) },
    });
  }
  async requeueStuckBroadcasts(beforeDate: Date): Promise<number> {
    const { count } = await this.prisma.broadcast.updateMany({
      where: { status: 'SENDING', updatedAt: { lt: beforeDate } },
      data: { status: 'SCHEDULED' },
    });
    return count;
  }

  // ---- anuncios ----
  async createAnnouncement(input: NewAnnouncement): Promise<AnnouncementRecord> {
    const row = await this.prisma.announcement.create({
      data: {
        ...contentData(input),
        priority: input.priority,
        dailyCap: input.dailyCap,
        publishAt: input.publishAt,
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      },
    });
    return toAnnouncement(row);
  }
  async findAnnouncement(id: string): Promise<AnnouncementRecord | null> {
    const row = await this.prisma.announcement.findUnique({ where: { id } });
    return row ? toAnnouncement(row) : null;
  }
  async listAnnouncements(filter: AnnouncementFilter): Promise<AnnouncementRecord[]> {
    const rows = await this.prisma.announcement.findMany({
      where: {
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
        ...(filter.active === undefined ? {} : { active: filter.active }),
        ...(filter.cursor ? before(filter.cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit,
    });
    return rows.map(toAnnouncement);
  }
  async updateAnnouncement(
    id: string,
    patch: AnnouncementPatch,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<Versioned<AnnouncementRecord>> {
    const data = patchData(patch);
    return this.versioned(
      () =>
        this.prisma.announcement.updateMany({
          where: { id, deletedAt: null, ...(expectedVersion ? { version: expectedVersion } : {}) },
          data: { ...data, updatedBy: actor, version: { increment: 1 } },
        }),
      () => this.findAnnouncement(id),
    );
  }
  softDeleteAnnouncement(
    id: string,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<Versioned<AnnouncementRecord>> {
    return this.versioned(
      () =>
        this.prisma.announcement.updateMany({
          where: { id, deletedAt: null, ...(expectedVersion ? { version: expectedVersion } : {}) },
          data: {
            deletedAt: new Date(),
            deletedBy: actor,
            updatedBy: actor,
            version: { increment: 1 },
          },
        }),
      () => this.findAnnouncement(id),
    );
  }
  async listLiveAnnouncements(now: Date): Promise<AnnouncementRecord[]> {
    const rows = await this.prisma.announcement.findMany({
      where: {
        active: true,
        deletedAt: null,
        AND: [
          { OR: [{ publishAt: null }, { publishAt: { lte: now } }] },
          { OR: [{ expireAt: null }, { expireAt: { gt: now } }] },
        ],
      },
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(toAnnouncement);
  }
  async announcementViews(userId: string, day: string): Promise<Map<string, number>> {
    const rows = await this.prisma.announcementView.findMany({ where: { userId, day } });
    return new Map(rows.map((r) => [r.announcementId, r.count]));
  }
  async recordAnnouncementView(
    announcementId: string,
    userId: string,
    day: string,
    cap: number,
  ): Promise<{ count: number; capped: boolean }> {
    // Alta con count=0 (ignora duplicado) + incremento condicionado al tope: atómico sin leer antes.
    await this.prisma.announcementView.createMany({
      data: [{ announcementId, userId, day, count: 0 }],
      skipDuplicates: true,
    });
    const { count } = await this.prisma.announcementView.updateMany({
      where: { announcementId, userId, day, count: { lt: cap } },
      data: { count: { increment: 1 }, lastShownAt: new Date() },
    });
    const row = await this.prisma.announcementView.findUnique({
      where: { announcementId_userId_day: { announcementId, userId, day } },
    });
    return { count: row?.count ?? 0, capped: count === 0 };
  }

  // ---- catálogo de eventos ----
  async createEvent(input: NewEvent): Promise<EventRecord | null> {
    try {
      const row = await this.prisma.eventDefinition.create({
        data: {
          key: input.key,
          name: input.name,
          description: input.description,
          category: input.category,
          severity: severityToDb(input.severity),
          mandatory: input.mandatory,
          system: input.system ?? false,
          defaultChannels: input.defaultChannels.map(channelToDb),
          templates: input.templates as Prisma.InputJsonValue,
          active: input.active,
          createdBy: input.createdBy,
          updatedBy: input.createdBy,
        },
      });
      return toEvent(row);
    } catch (error) {
      if (isCode(error, 'P2002')) return null;
      throw error;
    }
  }
  async findEvent(id: string): Promise<EventRecord | null> {
    const row = await this.prisma.eventDefinition.findUnique({ where: { id } });
    return row ? toEvent(row) : null;
  }
  async findEventByKey(key: string): Promise<EventRecord | null> {
    const row = await this.prisma.eventDefinition.findUnique({ where: { key } });
    return row ? toEvent(row) : null;
  }
  async listEvents(): Promise<EventRecord[]> {
    const rows = await this.prisma.eventDefinition.findMany({ orderBy: { key: 'asc' } });
    return rows.map(toEvent);
  }
  async updateEvent(
    id: string,
    patch: EventPatch,
    expectedVersion: number,
    actor: string,
  ): Promise<Versioned<EventRecord>> {
    const { severity, defaultChannels, templates, ...rest } = patch;
    return this.versioned(
      () =>
        this.prisma.eventDefinition.updateMany({
          where: { id, version: expectedVersion },
          data: {
            ...rest,
            ...(severity ? { severity: severityToDb(severity) } : {}),
            ...(defaultChannels ? { defaultChannels: defaultChannels.map(channelToDb) } : {}),
            ...(templates ? { templates: templates as Prisma.InputJsonValue } : {}),
            updatedBy: actor,
            version: { increment: 1 },
          },
        }),
      () => this.findEvent(id),
    );
  }
  async deleteEvent(id: string): Promise<boolean> {
    const { count } = await this.prisma.eventDefinition.deleteMany({ where: { id } });
    return count > 0;
  }

  // ---- preferencias ----
  async listPreferences(userId: string): Promise<PreferenceRecord[]> {
    const rows = await this.prisma.notificationPreference.findMany({ where: { userId } });
    return rows.map((r) => ({
      eventKey: r.eventKey,
      channel: channelFromDb(r.channel) as ChannelKey,
      enabled: r.enabled,
    }));
  }
  async setPreferences(userId: string, items: readonly PreferenceRecord[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((item) =>
        this.prisma.notificationPreference.upsert({
          where: {
            userId_eventKey_channel: {
              userId,
              eventKey: item.eventKey,
              channel: channelToDb(item.channel),
            },
          },
          create: {
            userId,
            eventKey: item.eventKey,
            channel: channelToDb(item.channel),
            enabled: item.enabled,
          },
          update: { enabled: item.enabled },
        }),
      ),
    );
  }

  // ---- dispositivos ----
  async touchDevice(
    userId: string,
    fingerprintHash: string,
    label: string | null,
    maxPerUser: number,
  ): Promise<{ isNew: boolean; knownBefore: number }> {
    return this.prisma.$transaction(async (tx) => {
      const knownBefore = await tx.knownDevice.count({ where: { userId } });
      const found = await tx.knownDevice.findUnique({
        where: { userId_fingerprintHash: { userId, fingerprintHash } },
      });
      if (found) {
        await tx.knownDevice.update({
          where: { id: found.id },
          data: { lastSeenAt: new Date(), seenCount: { increment: 1 } },
        });
        return { isNew: false, knownBefore };
      }
      await tx.knownDevice.create({ data: { userId, fingerprintHash, label } });
      // Tope por usuario: se descartan los menos recientes.
      const extra = await tx.knownDevice.findMany({
        where: { userId },
        orderBy: { lastSeenAt: 'desc' },
        skip: maxPerUser,
        select: { id: true },
      });
      if (extra.length > 0) {
        await tx.knownDevice.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
      }
      return { isNew: true, knownBefore };
    });
  }
  async purgeDevices(beforeDate: Date): Promise<number> {
    const { count } = await this.prisma.knownDevice.deleteMany({
      where: { lastSeenAt: { lt: beforeDate } },
    });
    return count;
  }

  /** Ejecuta un `updateMany` versionado y distingue "no existe" de "versión distinta". */
  private async versioned<T>(
    run: () => Promise<{ count: number }>,
    reload: () => Promise<T | null>,
  ): Promise<Versioned<T>> {
    const { count } = await run();
    const current = await reload();
    if (count > 0) return current;
    return current === null ? null : 'conflict';
  }
}
