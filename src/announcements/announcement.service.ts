import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { hasPermission, type Permission } from '@konnectere/contracts';
import { toContentFields, toContentPatch } from '../common/content-dto.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  ContentRepository,
  decodeCursor,
  encodeCursor,
  type UserContext,
} from '../repository/content.repository.js';
import {
  type AnnouncementPatch,
  type AnnouncementRecord,
  MessagingRepository,
} from '../repository/messaging.repository.js';
import { ImageService } from '../storage/image.service.js';
import { matchesTarget } from '../targeting/target.js';
import type { CreateAnnouncementInput, PatchAnnouncementInput } from './announcement.dto.js';

export function toAnnouncementView(r: AnnouncementRecord) {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    severity: r.severity,
    link: r.link,
    actionLabel: r.actionLabel,
    actionUrl: r.actionUrl,
    imageKey: r.imageKey,
    priority: r.priority,
    dailyCap: r.dailyCap,
    target: { type: r.targetType, selectors: r.selectors },
    permission: r.permission,
    publishAt: r.publishAt?.toISOString() ?? null,
    expireAt: r.expireAt?.toISOString() ?? null,
    active: r.active,
    version: r.version,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
    deletedAt: r.deletedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export interface PendingAnnouncement {
  id: string;
  title: string;
  body: string;
  severity: AnnouncementRecord['severity'];
  link: string | null;
  actionLabel: string | null;
  actionUrl: string | null;
  imageUrl: string | null;
  priority: number;
  dailyCap: number;
  shownToday: number;
}

/** Día calendario (`YYYY-MM-DD`) en la zona configurada: el tope diario se cuenta por día local. */
export function dayKey(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly content: ContentRepository,
    private readonly repo: MessagingRepository,
    private readonly images: ImageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(input: CreateAnnouncementInput, actor: string) {
    if (input.imageKey) await this.images.assertUploaded(input.imageKey);
    const created = await this.repo.createAnnouncement({
      ...toContentFields(input),
      priority: input.priority,
      dailyCap: input.dailyCap,
      publishAt: input.publishAt ?? null,
      createdBy: actor,
    });
    return toAnnouncementView(created);
  }

  async get(id: string) {
    return toAnnouncementView(await this.live(id));
  }

  async list(filter: {
    active?: boolean | undefined;
    deleted?: boolean | undefined;
    cursor?: string | undefined;
    limit: number;
  }) {
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) throw new UnprocessableEntityException('cursor inválido');
    const rows = await this.repo.listAnnouncements({
      limit: filter.limit + 1,
      ...(filter.active === undefined ? {} : { active: filter.active }),
      ...(filter.deleted ? { includeDeleted: true } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map(toAnnouncementView),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last) : null,
    };
  }

  async update(id: string, input: PatchAnnouncementInput, expectedVersion: number, actor: string) {
    const current = await this.live(id);
    if (input.imageKey) await this.images.assertUploaded(input.imageKey);
    const { version: _version, priority, dailyCap, publishAt, ...content } = input;
    const merged = {
      publishAt: publishAt === undefined ? current.publishAt : publishAt,
      expireAt: input.expireAt === undefined ? current.expireAt : input.expireAt,
    };
    if (merged.publishAt && merged.expireAt && merged.expireAt <= merged.publishAt) {
      throw new UnprocessableEntityException('expireAt debe ser posterior a publishAt');
    }
    const patch: AnnouncementPatch = {
      ...toContentPatch(content),
      ...(priority === undefined ? {} : { priority }),
      ...(dailyCap === undefined ? {} : { dailyCap }),
      ...(publishAt === undefined ? {} : { publishAt }),
    };
    return toAnnouncementView(
      this.unwrap(await this.repo.updateAnnouncement(id, patch, expectedVersion, actor)),
    );
  }

  async setActive(id: string, active: boolean, expectedVersion: number, actor: string) {
    await this.live(id);
    return toAnnouncementView(
      this.unwrap(await this.repo.updateAnnouncement(id, { active }, expectedVersion, actor)),
    );
  }

  async remove(id: string, expectedVersion: number | undefined, actor: string): Promise<void> {
    await this.live(id);
    this.unwrap(await this.repo.softDeleteAnnouncement(id, expectedVersion, actor));
  }

  // ---- lado del usuario final ----

  /** Anuncios vigentes para el usuario, por prioridad, que aún no alcanzaron su tope diario. */
  async pending(
    userId: string,
    permissions: readonly string[],
    now = new Date(),
  ): Promise<PendingAnnouncement[]> {
    const ctx = await this.content.getUserContext(userId);
    const day = dayKey(now, this.config.messaging.announcements.timezone);
    const [live, views] = await Promise.all([
      this.repo.listLiveAnnouncements(now),
      this.repo.announcementViews(userId, day),
    ]);
    const mine = live.filter((a) => this.visibleTo(a, userId, ctx, permissions));
    return Promise.all(
      mine
        .filter((a) => (views.get(a.id) ?? 0) < a.dailyCap)
        .map(async (a) => ({
          id: a.id,
          title: a.title,
          body: a.body,
          severity: a.severity,
          link: a.link,
          actionLabel: a.actionLabel,
          actionUrl: a.actionUrl,
          imageUrl: (await this.images.urlFor(a.imageKey)) ?? null,
          priority: a.priority,
          dailyCap: a.dailyCap,
          shownToday: views.get(a.id) ?? 0,
        })),
    );
  }

  /** Registra que se mostró (suma 1 sin pasar del tope). El estado es por usuario. */
  async markShown(userId: string, permissions: readonly string[], id: string, now = new Date()) {
    const found = (await this.repo.listLiveAnnouncements(now)).find((a) => a.id === id);
    const ctx = await this.content.getUserContext(userId);
    if (!found || !this.visibleTo(found, userId, ctx, permissions)) {
      throw new NotFoundException('Anuncio no encontrado');
    }
    const day = dayKey(now, this.config.messaging.announcements.timezone);
    const { count, capped } = await this.repo.recordAnnouncementView(
      id,
      userId,
      day,
      found.dailyCap,
    );
    return {
      shownToday: count,
      dailyCap: found.dailyCap,
      remaining: found.dailyCap - count,
      capped,
    };
  }

  private visibleTo(
    a: AnnouncementRecord,
    userId: string,
    ctx: UserContext | null,
    permissions: readonly string[],
  ): boolean {
    if (
      a.permission &&
      !hasPermission(permissions as readonly Permission[], a.permission as Permission)
    )
      return false;
    return matchesTarget(
      { type: a.targetType, selectors: a.selectors },
      {
        userId,
        tenantId: ctx?.tenantId ?? null,
        groupId: ctx?.groupId ?? null,
        unitId: ctx?.unitId ?? null,
      },
    );
  }

  private async live(id: string): Promise<AnnouncementRecord> {
    const record = await this.repo.findAnnouncement(id);
    if (!record || record.deletedAt) throw new NotFoundException('Anuncio no encontrado');
    return record;
  }

  private unwrap<T>(result: T | 'conflict' | null): T {
    if (result === 'conflict')
      throw new ConflictException('El anuncio cambió: recargar y reintentar');
    if (result === null) throw new NotFoundException('Anuncio no encontrado');
    return result;
  }
}
