import type { PushSubscriptionJson } from '@konnectere/contracts';

export type ChannelKey = 'email' | 'sms' | 'push' | 'inbox';
export type MessageStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'UNAVAILABLE';
export type ContentPolicy = 'NONE' | 'AUDIT';
export type SeverityKey = 'info' | 'success' | 'warning' | 'error';
export type DeliveryStateKey = 'PENDING' | 'DELIVERED' | 'FAILED';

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
  /** Id del mensaje en el proveedor (SMS): permite consultar el estado de entrega. */
  providerMessageId: string | null;
  deliveryState: DeliveryStateKey | null;
  deliveryCheckedAt: Date | null;
  deliveredAt: Date | null;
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
    | 'providerMessageId'
    | 'deliveryState'
    | 'deliveryCheckedAt'
    | 'deliveredAt'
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
  /** Broadcast de origen (null en notificaciones directas). */
  broadcastId: string | null;
  actionLabel: string | null;
  actionUrl: string | null;
  /** Clave de la imagen en el storage; se sirve por URL firmada de corta duración. */
  imageKey: string | null;
  /** Deja de mostrarse a partir de esta fecha. */
  expireAt: Date | null;
  /** Oculta por desactivación o baja lógica del broadcast de origen. */
  hidden: boolean;
  readAt: Date | null;
  createdAt: Date;
}
type NotificationExtras = 'broadcastId' | 'actionLabel' | 'actionUrl' | 'imageKey' | 'expireAt';
export type NewNotification = Omit<
  NotificationRecord,
  'id' | 'readAt' | 'createdAt' | 'hidden' | NotificationExtras
> &
  Partial<Pick<NotificationRecord, NotificationExtras>>;

export interface NotificationQuery {
  userId: string;
  unreadOnly: boolean;
  /** Referencia temporal para `expireAt` (por defecto, ahora). */
  now?: Date;
  cursor?: Cursor;
  limit: number;
}

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  kind: 'webpush' | 'fcm';
  target: string;
  subscription: PushSubscriptionJson | null;
  /** sha256 del id de sesión que la registró. */
  sessionHash: string | null;
  deviceId: string | null;
  createdAt: Date;
}
export type NewPushSubscription = Omit<
  PushSubscriptionRecord,
  'id' | 'createdAt' | 'sessionHash' | 'deviceId'
> &
  Partial<Pick<PushSubscriptionRecord, 'sessionHash' | 'deviceId'>>;
export interface PushSubscriptionFilter {
  sessionHash?: string;
  deviceId?: string;
  target?: string;
}

/** Atributos jerárquicos de un usuario (adaptador `claims`). `null` borra el valor. */
export interface UserAttributes {
  tenantId?: string | null;
  groupId?: string | null;
  unitId?: string | null;
}
export interface UserContext {
  userId: string;
  permissions: string[];
  tenantId: string | null;
  groupId: string | null;
  unitId: string | null;
}
/** Filtro por jerarquía: `userId` exacto o la conjunción de los atributos presentes. */
export interface UserSelector {
  user?: string;
  tenant?: string;
  group?: string;
  unit?: string;
}

/** Usuario conocido (buscador de personas del editor de reglas). */
export interface KnownUserSummary {
  userId: string;
  username: string | null;
  tenantId: string | null;
  groupId: string | null;
  unitId: string | null;
  lastSeenAt: Date;
}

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
  abstract countUnread(userId: string, now?: Date): Promise<number>;
  /** Idempotente por (broadcastId, userId): devuelve sólo las filas efectivamente creadas. */
  abstract createBroadcastNotifications(
    items: readonly NewNotification[],
  ): Promise<NotificationRecord[]>;
  /** Usuarios con una notificación de ese broadcast (para refrescar su contador al ocultarla o mostrarla). */
  abstract listBroadcastRecipients(broadcastId: string): Promise<string[]>;
  abstract setBroadcastHidden(broadcastId: string, hidden: boolean): Promise<number>;
  abstract setBroadcastExpiry(broadcastId: string, expireAt: Date | null): Promise<number>;
  abstract deleteBroadcastNotifications(broadcastId: string): Promise<number>;
  abstract broadcastStats(broadcastId: string): Promise<{ delivered: number; read: number }>;
  abstract markRead(userId: string, id: string, at: Date): Promise<boolean>;
  abstract markAllRead(userId: string, at: Date): Promise<number>;
  abstract deleteNotification(userId: string, id: string): Promise<boolean>;
  /** Borra notificaciones leídas antes de `before`. */
  abstract purgeReadNotifications(before: Date): Promise<number>;

  /**
   * Registra la suscripción. Si el mismo `target` estaba a nombre de OTRO usuario, esa suscripción se invalida
   * (se borra) en la misma transacción: nunca queda un dispositivo compartido entre usuarios. `invalidated` = cuántas.
   */
  abstract addPushSubscription(
    input: NewPushSubscription,
  ): Promise<{ record: PushSubscriptionRecord; invalidated: number }>;
  /** Borra las suscripciones del usuario que cumplan el filtro (al menos un criterio). Devuelve cuántas. */
  abstract removePushSubscriptionsWhere(
    userId: string,
    filter: PushSubscriptionFilter,
  ): Promise<number>;
  abstract removeAllPushSubscriptions(userId: string): Promise<number>;
  abstract removePushSubscription(userId: string, id: string): Promise<boolean>;
  abstract removePushSubscriptionsByIds(ids: readonly string[]): Promise<void>;
  abstract listPushSubscriptions(userIds: readonly string[]): Promise<PushSubscriptionRecord[]>;

  abstract touchUser(
    userId: string,
    permissions: readonly string[],
    username?: string | null,
  ): Promise<void>;
  /** Búsqueda por id o nombre de usuario (contiene, sin distinguir mayúsculas), más recientes primero. */
  abstract searchKnownUsers(q: string | undefined, limit: number): Promise<KnownUserSummary[]>;
  /** Permisos distintos vistos en las sesiones de los usuarios conocidos, ordenados. */
  abstract listKnownPermissions(): Promise<string[]>;
  /** Usuarios vistos cuyo set de permisos cubre `permission` (o que tienen `platform:admin`). */
  abstract findUserIdsByPermission(permission: string): Promise<string[]>;
  /** Upsert parcial de atributos jerárquicos (sólo las claves presentes). */
  abstract setUserAttributes(
    items: readonly ({ userId: string } & UserAttributes)[],
  ): Promise<number>;
  abstract getUserContext(userId: string): Promise<UserContext | null>;
  /** Usuarios vistos que cumplen ALGUNO de los selectores (hasta `limit`). `null` selectores = todos. */
  abstract findUserIdsBySelectors(
    selectors: readonly UserSelector[] | null,
    limit: number,
  ): Promise<string[]>;

  /** SMS aceptados con estado de entrega pendiente, creados desde `since` y no consultados desde `checkedBefore`. */
  abstract listSmsAwaitingStatus(filter: {
    since: Date;
    checkedBefore: Date;
    limit: number;
  }): Promise<MessageRecord[]>;
  abstract findMessageByProviderId(providerMessageId: string): Promise<MessageRecord | null>;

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
