import { randomUUID } from 'node:crypto';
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
  type PushSubscriptionFilter,
  type PushSubscriptionRecord,
  type UserAttributes,
  type UserContext,
  type UserSelector,
  type TemplateInput,
  type TemplatePatch,
  type TemplateRecord,
} from '../../src/repository/content.repository.js';

const after = <T extends { createdAt: Date; id: string }>(rows: T[], cursor?: Cursor): T[] =>
  rows
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
    .filter(
      (r) =>
        !cursor ||
        r.createdAt < cursor.createdAt ||
        (r.createdAt.getTime() === cursor.createdAt.getTime() && r.id < cursor.id),
    );

/** Repositorio en memoria para tests (comportamiento equivalente al de Prisma). */
export class MemoryContentRepository extends ContentRepository {
  layouts: LayoutRecord[] = [];
  templates: TemplateRecord[] = [];
  messages: MessageRecord[] = [];
  notifications: NotificationRecord[] = [];
  pushSubs: PushSubscriptionRecord[] = [];
  users = new Map<string, string[]>();
  attributes = new Map<string, UserAttributes>();
  usernames = new Map<string, string>();
  seen = new Map<string, Date>();
  lockHeld = false;
  failPing = false;
  private tick = 0;

  /** Reloj monótono: fechas distintas aunque se creen en el mismo milisegundo. */
  private now(): Date {
    this.tick += 1;
    return new Date(Date.now() + this.tick);
  }

  ping(): Promise<void> {
    return this.failPing ? Promise.reject(new Error('db down')) : Promise.resolve();
  }

  listLayouts() {
    return Promise.resolve([...this.layouts]);
  }
  findLayoutByBrand(brandId: string) {
    return Promise.resolve(this.layouts.find((l) => l.brandId === brandId) ?? null);
  }
  findLayout(id: string) {
    return Promise.resolve(this.layouts.find((l) => l.id === id) ?? null);
  }
  createLayout(input: LayoutInput) {
    if (this.layouts.some((l) => l.brandId === input.brandId)) return Promise.resolve(null);
    const record: LayoutRecord = {
      ...input,
      id: randomUUID(),
      version: 1,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.layouts.push(record);
    return Promise.resolve(record);
  }
  updateLayout(id: string, patch: Partial<LayoutInput>, expectedVersion?: number) {
    const found = this.layouts.find((l) => l.id === id);
    if (!found) return Promise.resolve(null);
    if (expectedVersion !== undefined && found.version !== expectedVersion) {
      return Promise.resolve('conflict' as const);
    }
    Object.assign(found, patch, { updatedAt: this.now(), version: found.version + 1 });
    return Promise.resolve(found);
  }
  deleteLayout(id: string) {
    const before = this.layouts.length;
    this.layouts = this.layouts.filter((l) => l.id !== id);
    return Promise.resolve(this.layouts.length < before);
  }

  listTemplates(filter: { key?: string; channel?: ChannelKey }) {
    return Promise.resolve(
      this.templates.filter(
        (t) =>
          (!filter.key || t.key === filter.key) &&
          (!filter.channel || t.channel === filter.channel),
      ),
    );
  }
  findTemplate(id: string) {
    return Promise.resolve(this.templates.find((t) => t.id === id) ?? null);
  }
  findActiveTemplate(key: string, channel: ChannelKey, locale: string) {
    const rows = this.templates
      .filter((t) => t.key === key && t.channel === channel && t.locale === locale && t.active)
      .sort((a, b) => b.version - a.version);
    return Promise.resolve(rows[0] ?? null);
  }
  createTemplate(input: TemplateInput) {
    const versions = this.templates
      .filter(
        (t) => t.key === input.key && t.channel === input.channel && t.locale === input.locale,
      )
      .map((t) => t.version);
    const record: TemplateRecord = {
      id: randomUUID(),
      key: input.key,
      channel: input.channel,
      locale: input.locale,
      subject: input.subject ?? null,
      bodyHtml: input.bodyHtml ?? null,
      bodyText: input.bodyText,
      version: Math.max(0, ...versions) + 1,
      active: input.active ?? true,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.templates.push(record);
    return Promise.resolve(record);
  }
  updateTemplate(id: string, patch: TemplatePatch) {
    const found = this.templates.find((t) => t.id === id);
    if (found) Object.assign(found, patch, { updatedAt: this.now() });
    return Promise.resolve(found ?? null);
  }
  deleteTemplate(id: string) {
    const before = this.templates.length;
    this.templates = this.templates.filter((t) => t.id !== id);
    return Promise.resolve(this.templates.length < before);
  }

  findMessageByKey(callerId: string, idempotencyKey: string) {
    return Promise.resolve(
      this.messages.find((m) => m.callerId === callerId && m.idempotencyKey === idempotencyKey) ??
        null,
    );
  }
  async createMessage(input: NewMessage) {
    const existing = await this.findMessageByKey(input.callerId, input.idempotencyKey);
    if (existing) return { record: existing, created: false };
    const record: MessageRecord = {
      ...input,
      id: randomUUID(),
      provider: null,
      status: 'PENDING',
      contentEnc: null,
      contentKeyId: null,
      contentExpiresAt: null,
      error: null,
      providerMessageId: null,
      deliveryState: null,
      deliveryCheckedAt: null,
      deliveredAt: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.messages.push(record);
    return { record, created: true };
  }
  updateMessage(id: string, patch: MessageUpdate) {
    const found = this.messages.find((m) => m.id === id) as MessageRecord;
    Object.assign(found, patch, { updatedAt: this.now() });
    return Promise.resolve(found);
  }
  findMessage(id: string) {
    return Promise.resolve(this.messages.find((m) => m.id === id) ?? null);
  }
  listMessages(filter: MessageFilter) {
    const rows = this.messages.filter(
      (m) =>
        (!filter.status || m.status === filter.status) &&
        (!filter.channel || m.channel === filter.channel) &&
        (!filter.sourceService || m.sourceService === filter.sourceService) &&
        (!filter.reference || m.userReference === filter.reference) &&
        (!filter.from || m.createdAt >= filter.from) &&
        (!filter.to || m.createdAt <= filter.to),
    );
    return Promise.resolve(after(rows, filter.cursor).slice(0, filter.limit));
  }
  purgeExpiredContent(now: Date) {
    let count = 0;
    for (const m of this.messages) {
      if (m.contentEnc && m.contentExpiresAt && m.contentExpiresAt <= now) {
        m.contentEnc = null;
        m.contentKeyId = null;
        m.contentExpiresAt = null;
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  createNotifications(items: readonly NewNotification[]) {
    const records = items.map((i): NotificationRecord => ({
      broadcastId: null,
      actionLabel: null,
      actionUrl: null,
      imageKey: null,
      expireAt: null,
      ...i,
      hidden: false,
      id: randomUUID(),
      readAt: null,
      createdAt: this.now(),
    }));
    this.notifications.push(...records);
    return Promise.resolve(records);
  }
  async createBroadcastNotifications(items: readonly NewNotification[]) {
    const fresh = items.filter(
      (i) =>
        !this.notifications.some((n) => n.broadcastId === i.broadcastId && n.userId === i.userId),
    );
    return this.createNotifications(fresh);
  }
  private visible(userId: string, now = new Date()) {
    return this.notifications.filter(
      (n) => n.userId === userId && !n.hidden && (!n.expireAt || n.expireAt > now),
    );
  }
  listNotifications(q: NotificationQuery) {
    const rows = this.visible(q.userId, q.now).filter((n) => !q.unreadOnly || !n.readAt);
    return Promise.resolve(after(rows, q.cursor).slice(0, q.limit));
  }
  countUnread(userId: string, now?: Date) {
    return Promise.resolve(this.visible(userId, now).filter((n) => !n.readAt).length);
  }
  listBroadcastRecipients(broadcastId: string) {
    return Promise.resolve([
      ...new Set(
        this.notifications.filter((n) => n.broadcastId === broadcastId).map((n) => n.userId),
      ),
    ]);
  }
  setBroadcastHidden(broadcastId: string, hidden: boolean) {
    const rows = this.notifications.filter((n) => n.broadcastId === broadcastId);
    for (const n of rows) n.hidden = hidden;
    return Promise.resolve(rows.length);
  }
  setBroadcastExpiry(broadcastId: string, expireAt: Date | null) {
    const rows = this.notifications.filter((n) => n.broadcastId === broadcastId);
    for (const n of rows) n.expireAt = expireAt;
    return Promise.resolve(rows.length);
  }
  deleteBroadcastNotifications(broadcastId: string) {
    const count = this.notifications.length;
    this.notifications = this.notifications.filter((n) => n.broadcastId !== broadcastId);
    return Promise.resolve(count - this.notifications.length);
  }
  broadcastStats(broadcastId: string) {
    const rows = this.notifications.filter((n) => n.broadcastId === broadcastId);
    return Promise.resolve({ delivered: rows.length, read: rows.filter((n) => n.readAt).length });
  }
  markRead(userId: string, id: string, at: Date) {
    const found = this.notifications.find((n) => n.id === id && n.userId === userId);
    if (found && !found.readAt) found.readAt = at;
    return Promise.resolve(!!found);
  }
  markAllRead(userId: string, at: Date) {
    const unread = this.notifications.filter((n) => n.userId === userId && !n.readAt);
    for (const n of unread) n.readAt = at;
    return Promise.resolve(unread.length);
  }
  deleteNotification(userId: string, id: string) {
    const before = this.notifications.length;
    this.notifications = this.notifications.filter((n) => !(n.id === id && n.userId === userId));
    return Promise.resolve(this.notifications.length < before);
  }
  purgeReadNotifications(before: Date) {
    const count = this.notifications.length;
    this.notifications = this.notifications.filter((n) => !(n.readAt && n.readAt < before));
    return Promise.resolve(count - this.notifications.length);
  }

  addPushSubscription(input: NewPushSubscription) {
    const before = this.pushSubs.length;
    this.pushSubs = this.pushSubs.filter(
      (s) => !(s.target === input.target && s.userId !== input.userId),
    );
    const invalidated = before - this.pushSubs.length;
    const existing = this.pushSubs.find(
      (s) => s.userId === input.userId && s.target === input.target,
    );
    if (existing) {
      Object.assign(existing, { sessionHash: null, deviceId: null, ...input });
      return Promise.resolve({ record: existing, invalidated });
    }
    const record: PushSubscriptionRecord = {
      sessionHash: null,
      deviceId: null,
      ...input,
      id: randomUUID(),
      createdAt: this.now(),
    };
    this.pushSubs.push(record);
    return Promise.resolve({ record, invalidated });
  }
  removePushSubscriptionsWhere(userId: string, f: PushSubscriptionFilter) {
    const hit = (s: PushSubscriptionRecord) =>
      s.userId === userId &&
      ((f.sessionHash !== undefined && s.sessionHash === f.sessionHash) ||
        (f.deviceId !== undefined && s.deviceId === f.deviceId) ||
        (f.target !== undefined && s.target === f.target));
    const before = this.pushSubs.length;
    this.pushSubs = this.pushSubs.filter((s) => !hit(s));
    return Promise.resolve(before - this.pushSubs.length);
  }
  removeAllPushSubscriptions(userId: string) {
    const before = this.pushSubs.length;
    this.pushSubs = this.pushSubs.filter((s) => s.userId !== userId);
    return Promise.resolve(before - this.pushSubs.length);
  }
  removePushSubscription(userId: string, id: string) {
    const before = this.pushSubs.length;
    this.pushSubs = this.pushSubs.filter((s) => !(s.id === id && s.userId === userId));
    return Promise.resolve(this.pushSubs.length < before);
  }
  removePushSubscriptionsByIds(ids: readonly string[]) {
    this.pushSubs = this.pushSubs.filter((s) => !ids.includes(s.id));
    return Promise.resolve();
  }
  listPushSubscriptions(userIds: readonly string[]) {
    return Promise.resolve(this.pushSubs.filter((s) => userIds.includes(s.userId)));
  }

  touchUser(userId: string, permissions: readonly string[], username?: string | null) {
    this.users.set(userId, [...permissions]);
    if (username) this.usernames.set(userId, username);
    this.seen.set(userId, this.now());
    return Promise.resolve();
  }
  searchKnownUsers(q: string | undefined, limit: number) {
    const term = q?.trim().toLowerCase();
    const rows = [...this.users.keys()]
      .filter(
        (id) =>
          !term ||
          id.toLowerCase().includes(term) ||
          (this.usernames.get(id) ?? '').toLowerCase().includes(term),
      )
      .map((userId) => {
        const a = this.attributes.get(userId) ?? {};
        return {
          userId,
          username: this.usernames.get(userId) ?? null,
          tenantId: a.tenantId ?? null,
          groupId: a.groupId ?? null,
          unitId: a.unitId ?? null,
          lastSeenAt: this.seen.get(userId) ?? new Date(0),
        };
      })
      .sort(
        (a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || (a.userId < b.userId ? -1 : 1),
      );
    return Promise.resolve(rows.slice(0, limit));
  }
  listKnownPermissions() {
    return Promise.resolve([...new Set([...this.users.values()].flat())].sort());
  }
  findUserIdsByPermission(permission: string) {
    return Promise.resolve(
      [...this.users.entries()]
        .filter(([, perms]) => perms.includes(permission) || perms.includes('platform:admin'))
        .map(([id]) => id),
    );
  }

  setUserAttributes(items: readonly ({ userId: string } & UserAttributes)[]) {
    for (const { userId, ...attrs } of items) {
      if (!this.users.has(userId)) this.users.set(userId, []);
      this.attributes.set(userId, { ...this.attributes.get(userId), ...attrs });
    }
    return Promise.resolve(items.length);
  }
  getUserContext(userId: string): Promise<UserContext | null> {
    const permissions = this.users.get(userId);
    if (!permissions) return Promise.resolve(null);
    const a = this.attributes.get(userId) ?? {};
    return Promise.resolve({
      userId,
      permissions,
      tenantId: a.tenantId ?? null,
      groupId: a.groupId ?? null,
      unitId: a.unitId ?? null,
    });
  }
  findUserIdsBySelectors(selectors: readonly UserSelector[] | null, limit: number) {
    const ids = [...this.users.keys()].sort();
    if (selectors === null) return Promise.resolve(ids.slice(0, limit));
    const match = (id: string, s: UserSelector) => {
      const a = this.attributes.get(id) ?? {};
      if (s.user) return id === s.user;
      return (
        (!s.tenant || a.tenantId === s.tenant) &&
        (!s.group || a.groupId === s.group) &&
        (!s.unit || a.unitId === s.unit)
      );
    };
    return Promise.resolve(ids.filter((id) => selectors.some((s) => match(id, s))).slice(0, limit));
  }

  listSmsAwaitingStatus(f: { since: Date; checkedBefore: Date; limit: number }) {
    return Promise.resolve(
      this.messages
        .filter(
          (m) =>
            m.channel === 'sms' &&
            m.status === 'ACCEPTED' &&
            m.deliveryState === 'PENDING' &&
            m.providerMessageId !== null &&
            m.createdAt >= f.since &&
            (!m.deliveryCheckedAt || m.deliveryCheckedAt < f.checkedBefore),
        )
        .slice(0, f.limit),
    );
  }
  findMessageByProviderId(providerMessageId: string) {
    return Promise.resolve(
      this.messages.find((m) => m.providerMessageId === providerMessageId) ?? null,
    );
  }

  async tryWithAdvisoryLock(_lockId: number, fn: () => Promise<void>) {
    if (this.lockHeld) return false;
    this.lockHeld = true;
    try {
      await fn();
    } finally {
      this.lockHeld = false;
    }
    return true;
  }
}
