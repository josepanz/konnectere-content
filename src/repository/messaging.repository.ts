import type { ChannelKey, Cursor, SeverityKey } from './content.repository.js';

export type TargetType = 'ALL' | 'TENANT' | 'GROUP' | 'UNIT' | 'USER';
export interface Selector {
  tenant?: string;
  group?: string;
  unit?: string;
  user?: string;
}
export interface TargetSpec {
  type: TargetType;
  selectors: Selector[];
}

export type BroadcastStatus = 'SCHEDULED' | 'SENDING' | 'SENT' | 'FAILED';

/** Contenido editable (compartido por broadcasts y anuncios). */
export interface ContentFields {
  title: string;
  body: string;
  severity: SeverityKey;
  link: string | null;
  actionLabel: string | null;
  actionUrl: string | null;
  imageKey: string | null;
  targetType: TargetType;
  selectors: Selector[];
  permission: string | null;
  expireAt: Date | null;
}

export interface BroadcastRecord extends ContentFields {
  id: string;
  category: string;
  publishAt: Date;
  status: BroadcastStatus;
  active: boolean;
  recipients: number;
  messageId: string | null;
  sentAt: Date | null;
  error: string | null;
  version: number;
  createdBy: string;
  updatedBy: string;
  deletedAt: Date | null;
  deletedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type NewBroadcast = ContentFields & {
  category: string;
  publishAt: Date;
  createdBy: string;
};
/** Campos que una edición puede cambiar; `status` lo fija el servicio (p. ej. FAILED -> SCHEDULED). */
export type BroadcastPatch = Partial<
  ContentFields & { category: string; publishAt: Date; active: boolean; status: BroadcastStatus }
>;
export interface BroadcastFilter {
  status?: BroadcastStatus;
  active?: boolean;
  q?: string;
  includeDeleted?: boolean;
  from?: Date;
  to?: Date;
  cursor?: Cursor;
  limit: number;
}

export interface AnnouncementRecord extends ContentFields {
  id: string;
  priority: number;
  dailyCap: number;
  publishAt: Date | null;
  active: boolean;
  version: number;
  createdBy: string;
  updatedBy: string;
  deletedAt: Date | null;
  deletedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type NewAnnouncement = ContentFields & {
  priority: number;
  dailyCap: number;
  publishAt: Date | null;
  createdBy: string;
};
export type AnnouncementPatch = Partial<
  ContentFields & { priority: number; dailyCap: number; publishAt: Date | null; active: boolean }
>;
export interface AnnouncementFilter {
  active?: boolean;
  includeDeleted?: boolean;
  cursor?: Cursor;
  limit: number;
}

export interface EventRecord {
  id: string;
  key: string;
  name: string;
  description: string;
  category: string;
  severity: SeverityKey;
  mandatory: boolean;
  system: boolean;
  defaultChannels: ChannelKey[];
  /** Clave de plantilla por canal; si falta, se usa la propia clave del evento. */
  templates: Partial<Record<ChannelKey, string>>;
  active: boolean;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}
export type NewEvent = Omit<
  EventRecord,
  'id' | 'version' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'system'
> & { system?: boolean };
export type EventPatch = Partial<
  Pick<
    EventRecord,
    | 'name'
    | 'description'
    | 'category'
    | 'severity'
    | 'mandatory'
    | 'defaultChannels'
    | 'templates'
    | 'active'
  >
>;

export interface PreferenceRecord {
  eventKey: string;
  channel: ChannelKey;
  enabled: boolean;
}

/** Puerto de persistencia de broadcasts, anuncios, catálogo de eventos, preferencias y dispositivos. */
export abstract class MessagingRepository {
  // ---- broadcasts ----
  abstract createBroadcast(input: NewBroadcast): Promise<BroadcastRecord>;
  abstract findBroadcast(id: string): Promise<BroadcastRecord | null>;
  abstract listBroadcasts(filter: BroadcastFilter): Promise<BroadcastRecord[]>;
  /** Actualiza e incrementa `version`; `'conflict'` si `expectedVersion` no coincide; `null` si no existe. */
  abstract updateBroadcast(
    id: string,
    patch: BroadcastPatch,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<BroadcastRecord | 'conflict' | null>;
  abstract softDeleteBroadcast(
    id: string,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<BroadcastRecord | 'conflict' | null>;
  /** SCHEDULED -> SENDING de forma atómica; `false` si otro ya lo tomó o dejó de ser elegible. */
  abstract claimBroadcast(id: string, now: Date): Promise<boolean>;
  /** Ids de broadcasts vencidos (SCHEDULED, activos, no borrados, `publishAt <= now`). */
  abstract listDueBroadcastIds(now: Date, limit: number): Promise<string[]>;
  abstract finishBroadcast(
    id: string,
    result:
      | { status: 'SENT'; recipients: number; messageId: string | null; sentAt: Date }
      | { status: 'FAILED'; error: string },
  ): Promise<void>;
  /** SENDING no actualizado desde `before` (el proceso cayó) vuelve a SCHEDULED. */
  abstract requeueStuckBroadcasts(before: Date): Promise<number>;

  // ---- anuncios ----
  abstract createAnnouncement(input: NewAnnouncement): Promise<AnnouncementRecord>;
  abstract findAnnouncement(id: string): Promise<AnnouncementRecord | null>;
  abstract listAnnouncements(filter: AnnouncementFilter): Promise<AnnouncementRecord[]>;
  abstract updateAnnouncement(
    id: string,
    patch: AnnouncementPatch,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<AnnouncementRecord | 'conflict' | null>;
  abstract softDeleteAnnouncement(
    id: string,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<AnnouncementRecord | 'conflict' | null>;
  /** Anuncios activos, no borrados y dentro de su ventana de publicación. */
  abstract listLiveAnnouncements(now: Date): Promise<AnnouncementRecord[]>;
  abstract announcementViews(userId: string, day: string): Promise<Map<string, number>>;
  /** Suma una visualización sin pasar de `cap`. `capped` = ya estaba en el tope (no se sumó). */
  abstract recordAnnouncementView(
    announcementId: string,
    userId: string,
    day: string,
    cap: number,
  ): Promise<{ count: number; capped: boolean }>;

  // ---- catálogo de eventos ----
  abstract createEvent(input: NewEvent): Promise<EventRecord | null>;
  abstract findEvent(id: string): Promise<EventRecord | null>;
  abstract findEventByKey(key: string): Promise<EventRecord | null>;
  abstract listEvents(): Promise<EventRecord[]>;
  abstract updateEvent(
    id: string,
    patch: EventPatch,
    expectedVersion: number,
    actor: string,
  ): Promise<EventRecord | 'conflict' | null>;
  abstract deleteEvent(id: string): Promise<boolean>;

  // ---- preferencias de canal ----
  abstract listPreferences(userId: string): Promise<PreferenceRecord[]>;
  abstract setPreferences(userId: string, items: readonly PreferenceRecord[]): Promise<void>;

  // ---- dispositivos conocidos ----
  /** Registra la visita; `isNew` si la huella no se conocía; `knownBefore` = dispositivos previos del usuario. */
  abstract touchDevice(
    userId: string,
    fingerprintHash: string,
    label: string | null,
    maxPerUser: number,
  ): Promise<{ isNew: boolean; knownBefore: number }>;
  abstract purgeDevices(before: Date): Promise<number>;
}
