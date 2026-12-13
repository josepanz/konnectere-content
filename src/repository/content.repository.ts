import type { PushSubscriptionJson } from '@konnectere/contracts';

export type ChannelKey = 'email' | 'sms' | 'push' | 'inbox';
export type MessageStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'UNAVAILABLE';
export type ContentPolicy = 'NONE' | 'AUDIT';
export type SeverityKey = 'info' | 'success' | 'warning' | 'error';

export interface LayoutRecord {
  id: string;
  brandId: string;
  name: string;
  headerHtml: string;
  footerHtml: string;
  primaryColor: string;
  backgroundColor: string;
  textColor: string;
  /** Concurrencia optimista: se incrementa en cada actualización. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
export type LayoutInput = Omit<LayoutRecord, 'id' | 'version' | 'createdAt' | 'updatedAt'>;

export interface TemplateRecord {
  id: string;
  key: string;
  channel: ChannelKey;
  locale: string;
  subject: string | null;
  bodyHtml: string | null;
  bodyText: string;
  version: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}
export interface TemplateInput {
  key: string;
  channel: ChannelKey;
  locale: string;
  subject?: string | null;
  bodyHtml?: string | null;
  bodyText: string;
  active?: boolean;
}
export type TemplatePatch = Partial<
  Pick<TemplateInput, 'subject' | 'bodyHtml' | 'bodyText' | 'active'>
>;

export interface MessageRecord {
  id: string;
  channel: ChannelKey;
  provider: string | null;
  status: MessageStatus;
  callerId: string;
  idempotencyKey: string;
  sourceService: string;
  userReference: string | null;
  requestId: string | null;
  recipient: string | null;
  templateKey: string | null;
  contentHash: string;
  contentPolicy: ContentPolicy;
  contentEnc: string | null;
  contentKeyId: string | null;
  contentExpiresAt: Date | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type NewMessage = Pick<
  MessageRecord,
  | 'channel'
  | 'callerId'
  | 'idempotencyKey'
  | 'sourceService'
  | 'userReference'
  | 'requestId'
  | 'recipient'
  | 'templateKey'
  | 'contentHash'
  | 'contentPolicy'
>;
export type MessageUpdate = Partial<
  Pick<
    MessageRecord,
    | 'provider'
    | 'status'
    | 'error'
    | 'contentEnc'
    | 'contentKeyId'
    | 'contentExpiresAt'
    | 'recipient'
  >
>;

export interface Cursor {
  createdAt: Date;
  id: string;
}

export interface MessageFilter {
  status?: MessageStatus;
  channel?: ChannelKey;
  sourceService?: string;
  /** Igual a `userReference` del mensaje. */
  reference?: string;
  from?: Date;
  to?: Date;
  cursor?: Cursor;
  /** Cantidad a devolver (el servicio pide `limit + 1` para saber si hay página siguiente). */
  limit: number;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  title: string;
  body: string;
  category: string;
  severity: SeverityKey;
  link: string | null;
  data: Record<string, unknown> | null;
  messageId: string | null;
  readAt: Date | null;
  createdAt: Date;
}
export type NewNotification = Omit<NotificationRecord, 'id' | 'readAt' | 'createdAt'>;

export interface NotificationQuery {
  userId: string;
  unreadOnly: boolean;
  cursor?: Cursor;
  limit: number;
}

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  kind: 'webpush' | 'fcm';
  target: string;
  subscription: PushSubscriptionJson | null;
  createdAt: Date;
}
export type NewPushSubscription = Omit<PushSubscriptionRecord, 'id' | 'createdAt'>;

/** Puerto de persistencia. Implementación real: `PrismaContentRepository`; en tests, una en memoria. */
export abstract class ContentRepository {
  abstract ping(): Promise<void>;

  abstract listLayouts(): Promise<LayoutRecord[]>;
  abstract findLayoutByBrand(brandId: string): Promise<LayoutRecord | null>;
  abstract findLayout(id: string): Promise<LayoutRecord | null>;
  /** Crea el layout de una marca; `null` si esa marca ya tiene uno (`brandId` único). */
  abstract createLayout(input: LayoutInput): Promise<LayoutRecord | null>;
  /**
   * Actualiza e incrementa `version`. Con `expectedVersion`, `'conflict'` si el registro cambió;
   * `null` si no existe.
   */
  abstract updateLayout(
    id: string,
    patch: Partial<LayoutInput>,
    expectedVersion?: number,
  ): Promise<LayoutRecord | 'conflict' | null>;
  abstract deleteLayout(id: string): Promise<boolean>;

  abstract listTemplates(filter: { key?: string; channel?: ChannelKey }): Promise<TemplateRecord[]>;
  abstract findTemplate(id: string): Promise<TemplateRecord | null>;
  /** Versión activa más alta para (key, channel, locale). */
  abstract findActiveTemplate(
    key: string,
    channel: ChannelKey,
    locale: string,
  ): Promise<TemplateRecord | null>;
  /** Crea una versión nueva (`max(version)+1` para key+channel+locale). */
  abstract createTemplate(input: TemplateInput): Promise<TemplateRecord>;
  abstract updateTemplate(id: string, patch: TemplatePatch): Promise<TemplateRecord | null>;
  abstract deleteTemplate(id: string): Promise<boolean>;

  abstract findMessageByKey(
    callerId: string,
    idempotencyKey: string,
  ): Promise<MessageRecord | null>;
  /** Inserta; si (callerId, idempotencyKey) ya existe devuelve el existente con `created: false`. */
  abstract createMessage(input: NewMessage): Promise<{ record: MessageRecord; created: boolean }>;
  abstract updateMessage(id: string, patch: MessageUpdate): Promise<MessageRecord>;
  abstract findMessage(id: string): Promise<MessageRecord | null>;
  abstract listMessages(filter: MessageFilter): Promise<MessageRecord[]>;
  /** Borra el contenido cifrado vencido (conserva la fila del ledger). Devuelve cuántos. */
  abstract purgeExpiredContent(now: Date): Promise<number>;

  abstract createNotifications(items: readonly NewNotification[]): Promise<NotificationRecord[]>;
  abstract listNotifications(query: NotificationQuery): Promise<NotificationRecord[]>;
  abstract countUnread(userId: string): Promise<number>;
  abstract markRead(userId: string, id: string, at: Date): Promise<boolean>;
  abstract markAllRead(userId: string, at: Date): Promise<number>;
  abstract deleteNotification(userId: string, id: string): Promise<boolean>;
  /** Borra notificaciones leídas antes de `before`. */
  abstract purgeReadNotifications(before: Date): Promise<number>;

  abstract addPushSubscription(input: NewPushSubscription): Promise<PushSubscriptionRecord>;
  abstract removePushSubscription(userId: string, id: string): Promise<boolean>;
  abstract removePushSubscriptionsByIds(ids: readonly string[]): Promise<void>;
  abstract listPushSubscriptions(userIds: readonly string[]): Promise<PushSubscriptionRecord[]>;

  abstract touchUser(userId: string, permissions: readonly string[]): Promise<void>;
  /** Usuarios vistos cuyo set de permisos cubre `permission` (o que tienen `platform:admin`). */
  abstract findUserIdsByPermission(permission: string): Promise<string[]>;

  /** Ejecuta `fn` sólo si se obtiene el advisory lock (no bloqueante). `false` si otra réplica lo tiene. */
  abstract tryWithAdvisoryLock(lockId: number, fn: () => Promise<void>): Promise<boolean>;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.createdAt.toISOString(), i: cursor.id })).toString(
    'base64url',
  );
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { t, i } = value as { t?: unknown; i?: unknown };
    if (typeof t !== 'string' || typeof i !== 'string') return null;
    const createdAt = new Date(t);
    return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: i };
  } catch {
    return null;
  }
}
