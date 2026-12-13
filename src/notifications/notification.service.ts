import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Notification } from '@konnectere/contracts';
import {
  ContentRepository,
  decodeCursor,
  encodeCursor,
  type NewNotification,
  type NotificationRecord,
} from '../repository/content.repository.js';
import { ImageService } from '../storage/image.service.js';
import { StreamHub } from './stream.hub.js';

/** Notificación con los campos agregados sobre el contrato base (acción e imagen firmada). */
export interface NotificationDto extends Notification {
  actionLabel?: string;
  actionUrl?: string;
  /** URL firmada de corta duración (la clave del objeto nunca sale del servicio). */
  imageUrl?: string;
}
export interface NotificationPageDto {
  items: NotificationDto[];
  nextCursor: string | null;
}

export function toNotificationDto(record: NotificationRecord, imageUrl?: string): NotificationDto {
  return {
    id: record.id,
    title: record.title,
    body: record.body,
    category: record.category,
    severity: record.severity,
    ...(record.link ? { link: record.link } : {}),
    ...(record.actionLabel && record.actionUrl
      ? { actionLabel: record.actionLabel, actionUrl: record.actionUrl }
      : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(record.data ? { data: record.data } : {}),
    readAt: record.readAt ? record.readAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
  };
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

@Injectable()
export class NotificationService {
  constructor(
    private readonly repo: ContentRepository,
    private readonly hub: StreamHub,
    private readonly images: ImageService,
  ) {}

  /** Persiste una notificación por usuario y la emite por SSE (+ contador actualizado). */
  async createFor(
    userIds: readonly string[],
    template: Omit<NewNotification, 'userId'>,
  ): Promise<NotificationRecord[]> {
    const unique = [...new Set(userIds)];
    const records = await this.repo.createNotifications(
      unique.map((userId) => ({ ...template, userId })),
    );
    await this.publish(records);
    return records;
  }

  /**
   * Emite por SSE `notification.created` y el contador de cada notificación recién creada. Por defecto en orden;
   * con `parallel` (broadcasts grandes) en tandas concurrentes: el orden entre usuarios distintos no importa.
   */
  async publish(records: readonly NotificationRecord[], parallel = false): Promise<void> {
    const emit = async (record: NotificationRecord) => {
      await this.hub.emit({
        userId: record.userId,
        event: 'notification.created',
        data: toNotificationDto(record, await this.images.urlFor(record.imageKey)),
      });
      await this.emitCount(record.userId);
    };
    if (!parallel) {
      for (const record of records) await emit(record);
      return;
    }
    const BATCH = 50;
    for (let i = 0; i < records.length; i += BATCH) {
      await Promise.all(records.slice(i, i + BATCH).map(emit));
    }
  }

  async list(
    userId: string,
    query: {
      cursor?: string | undefined;
      limit?: number | undefined;
      unread?: boolean | undefined;
    },
  ): Promise<NotificationPageDto> {
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    if (query.cursor && !cursor) throw new BadRequestException('cursor inválido');
    const rows = await this.repo.listNotifications({
      userId,
      unreadOnly: query.unread ?? false,
      limit: limit + 1,
      ...(cursor ? { cursor } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(
        page.map(async (r) => toNotificationDto(r, await this.images.urlFor(r.imageKey))),
      ),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    };
  }

  unreadCount(userId: string): Promise<number> {
    return this.repo.countUnread(userId);
  }

  async markRead(userId: string, id: string): Promise<void> {
    if (!(await this.repo.markRead(userId, id, new Date()))) {
      throw new NotFoundException('Notificación no encontrada');
    }
    await this.hub.emit({ userId, event: 'notification.read', data: { id } });
    await this.emitCount(userId);
  }

  async markAllRead(userId: string): Promise<void> {
    await this.repo.markAllRead(userId, new Date());
    await this.emitCount(userId);
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.repo.deleteNotification(userId, id))) {
      throw new NotFoundException('Notificación no encontrada');
    }
    await this.emitCount(userId);
  }

  async emitCount(userId: string): Promise<void> {
    await this.hub.emit({
      userId,
      event: 'unread-count',
      data: { count: await this.repo.countUnread(userId) },
    });
  }
}
