import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { toContentFields, toContentPatch } from '../common/content-dto.js';
import { sha256Hex } from '../common/crypto.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { NotificationService } from '../notifications/notification.service.js';
import {
  ContentRepository,
  decodeCursor,
  encodeCursor,
  type NewNotification,
} from '../repository/content.repository.js';
import {
  type BroadcastPatch,
  type BroadcastRecord,
  MessagingRepository,
} from '../repository/messaging.repository.js';
import { ImageService } from '../storage/image.service.js';
import { RECIPIENT_RESOLVER, RecipientResolver } from '../targeting/recipient-resolver.js';
import type { TargetSpec } from '../targeting/target.types.js';
import type { CreateBroadcastInput, PatchBroadcastInput } from './broadcast.dto.js';

export const BROADCAST_LOCK_ID = 7_340_113;
const CHUNK = 1000;
/** Tolerancia de reloj: un `publishAt` a menos de esto de ahora se considera inmediato. */
const IMMEDIATE_MS = 2000;

export interface BroadcastView extends ReturnType<typeof toBroadcastView> {
  stats?: { delivered: number; read: number };
}

export function toBroadcastView(r: BroadcastRecord) {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    category: r.category,
    severity: r.severity,
    link: r.link,
    actionLabel: r.actionLabel,
    actionUrl: r.actionUrl,
    imageKey: r.imageKey,
    target: { type: r.targetType, selectors: r.selectors },
    permission: r.permission,
    publishAt: r.publishAt.toISOString(),
    expireAt: r.expireAt?.toISOString() ?? null,
    status: r.status,
    active: r.active,
    recipients: r.recipients,
    sentAt: r.sentAt?.toISOString() ?? null,
    error: r.error,
    version: r.version,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
    deletedAt: r.deletedAt?.toISOString() ?? null,
    deletedBy: r.deletedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const CONTENT_KEYS = new Set([
  'title',
  'body',
  'severity',
  'link',
  'actionLabel',
  'actionUrl',
  'imageKey',
  'target',
  'permission',
  'category',
  'publishAt',
]);

@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);

  constructor(
    private readonly content: ContentRepository,
    private readonly repo: MessagingRepository,
    private readonly notifications: NotificationService,
    private readonly images: ImageService,
    @Inject(RECIPIENT_RESOLVER) private readonly resolver: RecipientResolver,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Cantidad de usuarios que alcanzaría un destino (para la vista previa del alta). */
  async previewRecipients(target: TargetSpec | undefined, permission?: string | null) {
    const ids = await this.resolver.resolve(target ?? { type: 'ALL', selectors: [] }, permission);
    return { recipients: ids.length, resolver: this.resolver.id };
  }

  /** Alta. `actor` sale SIEMPRE de la sesión autenticada. Si `publishAt` es inmediato, se envía en el acto. */
  async create(
    input: CreateBroadcastInput,
    actor: string,
    now = new Date(),
  ): Promise<BroadcastView> {
    if (input.imageKey) await this.images.assertUploaded(input.imageKey);
    const publishAt = input.publishAt ?? now;
    const created = await this.repo.createBroadcast({
      ...toContentFields(input),
      category: input.category ?? 'general',
      publishAt,
      createdBy: actor,
    });
    if (publishAt.getTime() - now.getTime() <= IMMEDIATE_MS) {
      await this.dispatchIfClaimed(
        created.id,
        new Date(Math.max(now.getTime(), publishAt.getTime())),
      );
    }
    return toBroadcastView((await this.repo.findBroadcast(created.id)) ?? created);
  }

  async get(id: string): Promise<BroadcastView> {
    const record = await this.live(id);
    const stats = record.status === 'SENT' ? await this.content.broadcastStats(id) : undefined;
    return { ...toBroadcastView(record), ...(stats ? { stats } : {}) };
  }

  async list(filter: {
    status?: BroadcastRecord['status'] | undefined;
    active?: boolean | undefined;
    q?: string | undefined;
    deleted?: boolean | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    cursor?: string | undefined;
    limit: number;
  }) {
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) throw new UnprocessableEntityException('cursor inválido');
    const rows = await this.repo.listBroadcasts({
      limit: filter.limit + 1,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.active === undefined ? {} : { active: filter.active }),
      ...(filter.q ? { q: filter.q } : {}),
      ...(filter.deleted ? { includeDeleted: true } : {}),
      ...(filter.from ? { from: filter.from } : {}),
      ...(filter.to ? { to: filter.to } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map(toBroadcastView),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last) : null,
    };
  }

  /**
   * Edición con `If-Match`/`version`. Programado o fallido: se edita todo (un fallido vuelve a programarse).
   * Ya enviado: sólo `expireAt` (se propaga a las notificaciones). En envío: 409.
   */
  async update(
    id: string,
    input: PatchBroadcastInput,
    expectedVersion: number,
    actor: string,
  ): Promise<BroadcastView> {
    const current = await this.live(id);
    this.assertEditable(current);
    const { version: _version, ...fields } = input;
    const keys = Object.entries(fields)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    if (current.status === 'SENT' && keys.some((k) => CONTENT_KEYS.has(k))) {
      throw new ConflictException(
        'El broadcast ya se envió: sólo se puede cambiar expireAt, activar/desactivar o borrar',
      );
    }
    if (input.imageKey) await this.images.assertUploaded(input.imageKey);
    const merged = {
      publishAt: input.publishAt ?? current.publishAt,
      expireAt: input.expireAt === undefined ? current.expireAt : input.expireAt,
    };
    if (merged.expireAt && merged.expireAt <= merged.publishAt) {
      throw new UnprocessableEntityException('expireAt debe ser posterior a publishAt');
    }
    const patch: BroadcastPatch = {
      ...toContentPatch(fields),
      ...(input.category ? { category: input.category } : {}),
      ...(input.publishAt ? { publishAt: input.publishAt } : {}),
      ...(current.status === 'FAILED' ? { status: 'SCHEDULED' as const } : {}),
    };
    const updated = await this.repo.updateBroadcast(id, patch, expectedVersion, actor);
    if (updated === 'conflict')
      throw new ConflictException('El broadcast cambió: recargar y reintentar');
    if (!updated) throw new NotFoundException('Broadcast no encontrado');
    if (current.status === 'SENT' && input.expireAt !== undefined) {
      await this.content.setBroadcastExpiry(id, input.expireAt);
    }
    return toBroadcastView(updated);
  }

  /** Activar/desactivar. Un broadcast enviado y desactivado deja de verse en los inbox (se oculta, no se borra). */
  async setActive(id: string, active: boolean, expectedVersion: number, actor: string) {
    const current = await this.live(id);
    this.assertEditable(current);
    const updated = await this.repo.updateBroadcast(id, { active }, expectedVersion, actor);
    if (updated === 'conflict')
      throw new ConflictException('El broadcast cambió: recargar y reintentar');
    if (!updated) throw new NotFoundException('Broadcast no encontrado');
    if (current.status === 'SENT') await this.setHidden(id, !active);
    return toBroadcastView(updated);
  }

  /** Baja lógica: conserva la fila (auditoría) y oculta lo ya entregado. */
  async remove(id: string, expectedVersion: number | undefined, actor: string): Promise<void> {
    const current = await this.live(id);
    this.assertEditable(current);
    const deleted = await this.repo.softDeleteBroadcast(id, expectedVersion, actor);
    if (deleted === 'conflict')
      throw new ConflictException('El broadcast cambió: recargar y reintentar');
    if (!deleted) throw new NotFoundException('Broadcast no encontrado');
    if (current.status === 'SENT') await this.setHidden(id, true);
  }

  /** Oculta/muestra lo entregado y avisa por SSE (`unread-count`) a cada destinatario para que su inbox se actualice en vivo. */
  private async setHidden(id: string, hidden: boolean): Promise<void> {
    await this.content.setBroadcastHidden(id, hidden);
    const users = await this.content.listBroadcastRecipients(id);
    const BATCH = 50;
    for (let i = 0; i < users.length; i += BATCH) {
      await Promise.all(users.slice(i, i + BATCH).map((u) => this.notifications.emitCount(u)));
    }
  }

  // ---- envío ----

  /** Procesa los vencidos (SCHEDULED, activos, no borrados). Lo invoca el scheduler bajo advisory lock. */
  async runDue(now = new Date()): Promise<{ dispatched: number; requeued: number }> {
    const requeued = await this.repo.requeueStuckBroadcasts(
      new Date(now.getTime() - this.config.messaging.scheduler.stuckMs),
    );
    let dispatched = 0;
    for (const id of await this.repo.listDueBroadcastIds(now, 50)) {
      if (await this.dispatchIfClaimed(id, now)) dispatched += 1;
    }
    return { dispatched, requeued };
  }

  private async dispatchIfClaimed(id: string, now: Date): Promise<boolean> {
    if (!(await this.repo.claimBroadcast(id, now))) return false;
    const record = await this.repo.findBroadcast(id);
    if (record) await this.dispatch(record);
    return true;
  }

  /** Resuelve destinatarios, registra el mensaje en el ledger y crea las notificaciones (idempotente por usuario). */
  private async dispatch(b: BroadcastRecord): Promise<void> {
    try {
      const users = await this.resolver.resolve(
        { type: b.targetType, selectors: b.selectors },
        b.permission,
      );
      const { record: message } = await this.content.createMessage({
        channel: 'inbox',
        callerId: `admin:${b.createdBy}`,
        idempotencyKey: `broadcast:${b.id}`,
        sourceService: 'admin',
        userReference: b.createdBy,
        requestId: null,
        recipient: `broadcast:${b.targetType.toLowerCase()}`,
        templateKey: null,
        contentHash: sha256Hex(b.id),
        contentPolicy: 'NONE',
      });
      for (let i = 0; i < users.length; i += CHUNK) {
        const created = await this.content.createBroadcastNotifications(
          users.slice(i, i + CHUNK).map((userId) => this.notificationFor(b, userId, message.id)),
        );
        await this.notifications.publish(created, true);
      }
      await this.content.updateMessage(message.id, {
        status: users.length > 0 ? 'ACCEPTED' : 'REJECTED',
        provider: 'inbox',
        error: users.length > 0 ? null : 'sin destinatarios',
      });
      await this.repo.finishBroadcast(b.id, {
        status: 'SENT',
        recipients: users.length,
        messageId: message.id,
        sentAt: new Date(),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error interno';
      this.logger.error(`Broadcast ${b.id} falló: ${reason}`);
      await this.repo.finishBroadcast(b.id, { status: 'FAILED', error: reason });
    }
  }

  private notificationFor(b: BroadcastRecord, userId: string, messageId: string): NewNotification {
    return {
      userId,
      title: b.title,
      body: b.body,
      category: b.category,
      severity: b.severity,
      link: b.link,
      actionLabel: b.actionLabel,
      actionUrl: b.actionUrl,
      imageKey: b.imageKey,
      expireAt: b.expireAt,
      broadcastId: b.id,
      data: null,
      messageId,
    };
  }

  private async live(id: string): Promise<BroadcastRecord> {
    const record = await this.repo.findBroadcast(id);
    if (!record || record.deletedAt) throw new NotFoundException('Broadcast no encontrado');
    return record;
  }

  private assertEditable(record: BroadcastRecord): void {
    if (record.status === 'SENDING') {
      throw new ConflictException('El broadcast se está enviando: reintentar en unos segundos');
    }
  }
}
