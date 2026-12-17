import { randomUUID } from 'node:crypto';
import type { Cursor } from '../../src/repository/content.repository.js';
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
  type Versioned,
} from '../../src/repository/messaging.repository.js';
import type { ChannelKey } from '../../src/repository/content.repository.js';
import type {
  EmissionFilter,
  EmissionRecord,
  EmissionResult,
  NewEmission,
  NewRule,
  RulePatch,
  RuleRecord,
} from '../../src/rules/rule.types.js';

const newest = <T extends { createdAt: Date; id: string }>(rows: T[], cursor?: Cursor): T[] =>
  rows
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
    .filter(
      (r) =>
        !cursor ||
        r.createdAt < cursor.createdAt ||
        (r.createdAt.getTime() === cursor.createdAt.getTime() && r.id < cursor.id),
    );

type Row = { id: string; version: number; updatedAt: Date; deletedAt?: Date | null };

/** Repositorio en memoria de broadcasts, anuncios, eventos, preferencias y dispositivos. */
export class MemoryMessagingRepository extends MessagingRepository {
  broadcasts: BroadcastRecord[] = [];
  announcements: AnnouncementRecord[] = [];
  views = new Map<string, number>();
  events: EventRecord[] = [];
  prefs = new Map<string, PreferenceRecord[]>();
  devices = new Map<string, { hash: string; label: string | null; lastSeenAt: Date }[]>();
  rules: RuleRecord[] = [];
  emissions: EmissionRecord[] = [];
  throttles = new Map<string, Date>();
  private tick = 0;

  private now(): Date {
    this.tick += 1;
    return new Date(Date.now() + this.tick);
  }

  private bump<T extends Row>(
    found: T | undefined,
    expected: number | undefined,
    actor: string,
    apply: (row: T) => void,
  ): Versioned<T> {
    if (!found) return null;
    if (expected !== undefined && found.version !== expected) return 'conflict';
    apply(found);
    Object.assign(found, { updatedBy: actor, updatedAt: this.now(), version: found.version + 1 });
    return found;
  }

  // ---- broadcasts ----
  createBroadcast(input: NewBroadcast) {
    const record: BroadcastRecord = {
      ...input,
      id: randomUUID(),
      status: 'SCHEDULED',
      active: true,
      recipients: 0,
      messageId: null,
      sentAt: null,
      error: null,
      version: 1,
      updatedBy: input.createdBy,
      deletedAt: null,
      deletedBy: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.broadcasts.push(record);
    return Promise.resolve(record);
  }
  findBroadcast(id: string) {
    return Promise.resolve(this.broadcasts.find((b) => b.id === id) ?? null);
  }
  listBroadcasts(f: BroadcastFilter) {
    const rows = this.broadcasts.filter(
      (b) =>
        (f.includeDeleted || !b.deletedAt) &&
        (!f.status || b.status === f.status) &&
        (f.active === undefined || b.active === f.active) &&
        (!f.q || b.title.toLowerCase().includes(f.q.toLowerCase())) &&
        (!f.from || b.createdAt >= f.from) &&
        (!f.to || b.createdAt <= f.to),
    );
    return Promise.resolve(newest(rows, f.cursor).slice(0, f.limit));
  }
  updateBroadcast(id: string, patch: BroadcastPatch, expected: number | undefined, actor: string) {
    const found = this.broadcasts.find((b) => b.id === id && !b.deletedAt);
    return Promise.resolve(this.bump(found, expected, actor, (b) => Object.assign(b, patch)));
  }
  softDeleteBroadcast(id: string, expected: number | undefined, actor: string) {
    const found = this.broadcasts.find((b) => b.id === id && !b.deletedAt);
    return Promise.resolve(
      this.bump(found, expected, actor, (b) => {
        b.deletedAt = new Date();
        b.deletedBy = actor;
      }),
    );
  }
  claimBroadcast(id: string, now: Date) {
    const b = this.broadcasts.find((x) => x.id === id);
    const ok = !!b && b.status === 'SCHEDULED' && b.active && !b.deletedAt && b.publishAt <= now;
    if (ok) {
      b.status = 'SENDING';
      b.updatedAt = this.now();
    }
    return Promise.resolve(ok);
  }
  listDueBroadcastIds(now: Date, limit: number) {
    return Promise.resolve(
      this.broadcasts
        .filter((b) => b.status === 'SCHEDULED' && b.active && !b.deletedAt && b.publishAt <= now)
        .slice(0, limit)
        .map((b) => b.id),
    );
  }
  finishBroadcast(
    id: string,
    result:
      | { status: 'SENT'; recipients: number; messageId: string | null; sentAt: Date }
      | { status: 'FAILED'; error: string },
  ) {
    const b = this.broadcasts.find((x) => x.id === id && x.status === 'SENDING');
    if (b) Object.assign(b, result, { updatedAt: this.now() });
    return Promise.resolve();
  }
  requeueStuckBroadcasts(before: Date) {
    const rows = this.broadcasts.filter((b) => b.status === 'SENDING' && b.updatedAt < before);
    for (const b of rows) b.status = 'SCHEDULED';
    return Promise.resolve(rows.length);
  }

  // ---- anuncios ----
  createAnnouncement(input: NewAnnouncement) {
    const record: AnnouncementRecord = {
      ...input,
      id: randomUUID(),
      active: true,
      version: 1,
      updatedBy: input.createdBy,
      deletedAt: null,
      deletedBy: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.announcements.push(record);
    return Promise.resolve(record);
  }
  findAnnouncement(id: string) {
    return Promise.resolve(this.announcements.find((a) => a.id === id) ?? null);
  }
  listAnnouncements(f: AnnouncementFilter) {
    const rows = this.announcements.filter(
      (a) =>
        (f.includeDeleted || !a.deletedAt) && (f.active === undefined || a.active === f.active),
    );
    return Promise.resolve(newest(rows, f.cursor).slice(0, f.limit));
  }
  updateAnnouncement(
    id: string,
    patch: AnnouncementPatch,
    expected: number | undefined,
    actor: string,
  ) {
    const found = this.announcements.find((a) => a.id === id && !a.deletedAt);
    return Promise.resolve(this.bump(found, expected, actor, (a) => Object.assign(a, patch)));
  }
  softDeleteAnnouncement(id: string, expected: number | undefined, actor: string) {
    const found = this.announcements.find((a) => a.id === id && !a.deletedAt);
    return Promise.resolve(
      this.bump(found, expected, actor, (a) => {
        a.deletedAt = new Date();
        a.deletedBy = actor;
      }),
    );
  }
  listLiveAnnouncements(now: Date) {
    return Promise.resolve(
      this.announcements
        .filter(
          (a) =>
            a.active &&
            !a.deletedAt &&
            (!a.publishAt || a.publishAt <= now) &&
            (!a.expireAt || a.expireAt > now),
        )
        .sort((a, b) => b.priority - a.priority),
    );
  }
  announcementViews(userId: string, day: string) {
    const out = new Map<string, number>();
    for (const [key, count] of this.views) {
      const [announcementId, u, d] = key.split('|');
      if (u === userId && d === day && announcementId) out.set(announcementId, count);
    }
    return Promise.resolve(out);
  }
  recordAnnouncementView(announcementId: string, userId: string, day: string, cap: number) {
    const key = `${announcementId}|${userId}|${day}`;
    const count = this.views.get(key) ?? 0;
    if (count >= cap) return Promise.resolve({ count, capped: true });
    this.views.set(key, count + 1);
    return Promise.resolve({ count: count + 1, capped: false });
  }

  // ---- eventos ----
  createEvent(input: NewEvent) {
    if (this.events.some((e) => e.key === input.key)) return Promise.resolve(null);
    const record: EventRecord = {
      ...input,
      source: input.source ?? null,
      contextSchema: input.contextSchema ?? [],
      resourceType: input.resourceType ?? null,
      system: input.system ?? false,
      id: randomUUID(),
      version: 1,
      updatedBy: input.createdBy,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.events.push(record);
    return Promise.resolve(record);
  }
  findEvent(id: string) {
    return Promise.resolve(this.events.find((e) => e.id === id) ?? null);
  }
  findEventByKey(key: string) {
    return Promise.resolve(this.events.find((e) => e.key === key) ?? null);
  }
  listEvents() {
    return Promise.resolve([...this.events].sort((a, b) => a.key.localeCompare(b.key)));
  }
  updateEvent(id: string, patch: EventPatch, expected: number, actor: string) {
    const found = this.events.find((e) => e.id === id);
    return Promise.resolve(this.bump(found, expected, actor, (e) => Object.assign(e, patch)));
  }
  deleteEvent(id: string) {
    const before = this.events.length;
    this.events = this.events.filter((e) => e.id !== id);
    return Promise.resolve(this.events.length < before);
  }

  // ---- reglas ----
  createRule(input: NewRule) {
    const record: RuleRecord = {
      ...input,
      id: randomUUID(),
      version: 1,
      updatedBy: input.createdBy,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.rules.push(record);
    return Promise.resolve(record);
  }
  findRule(id: string) {
    return Promise.resolve(this.rules.find((r) => r.id === id) ?? null);
  }
  private ordered(rows: RuleRecord[]) {
    return [...rows].sort(
      (a, b) =>
        a.priority - b.priority ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : 1),
    );
  }
  listRules(f: { eventKey?: string; active?: boolean }) {
    return Promise.resolve(
      this.ordered(
        this.rules.filter(
          (r) =>
            (!f.eventKey || r.eventKey === f.eventKey) &&
            (f.active === undefined || r.active === f.active),
        ),
      ).sort((a, b) => a.eventKey.localeCompare(b.eventKey)),
    );
  }
  listActiveRules(eventKey: string, limit: number) {
    return Promise.resolve(
      this.ordered(this.rules.filter((r) => r.eventKey === eventKey && r.active)).slice(0, limit),
    );
  }
  updateRule(id: string, patch: RulePatch, expected: number | undefined, actor: string) {
    const found = this.rules.find((r) => r.id === id);
    return Promise.resolve(this.bump(found, expected, actor, (r) => Object.assign(r, patch)));
  }
  deleteRule(id: string) {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.id !== id);
    return Promise.resolve(this.rules.length < before);
  }
  seeds = new Map<string, { ruleId: string; deletedAt: Date | null }>();
  findRuleSeed(eventKey: string, seedKey: string) {
    return Promise.resolve(this.seeds.get(`${eventKey}|${seedKey}`) ?? null);
  }
  setRuleSeed(eventKey: string, seedKey: string, ruleId: string) {
    this.seeds.set(`${eventKey}|${seedKey}`, { ruleId, deletedAt: null });
    return Promise.resolve();
  }
  markRuleSeedDeleted(ruleId: string) {
    for (const seed of this.seeds.values()) {
      if (seed.ruleId === ruleId && !seed.deletedAt) seed.deletedAt = new Date();
    }
    return Promise.resolve();
  }
  countRulesByEvent() {
    const out = new Map<string, { total: number; active: number }>();
    for (const r of this.rules) {
      const entry = out.get(r.eventKey) ?? { total: 0, active: 0 };
      entry.total += 1;
      if (r.active) entry.active += 1;
      out.set(r.eventKey, entry);
    }
    return Promise.resolve(out);
  }
  claimThrottle(ruleId: string, keys: readonly string[], windowMs: number, now: Date) {
    const allowed: string[] = [];
    for (const key of keys) {
      const id = `${ruleId}|${key}`;
      const expires = this.throttles.get(id);
      if (!expires || expires <= now) {
        this.throttles.set(id, new Date(now.getTime() + windowMs));
        allowed.push(key);
      }
    }
    return Promise.resolve(allowed);
  }
  purgeThrottles(now: Date) {
    let count = 0;
    for (const [key, expires] of this.throttles) {
      if (expires < now) {
        this.throttles.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  // ---- emisiones ----
  insertEmission(input: NewEmission) {
    const existing = this.emissions.find(
      (e) => e.source === input.source && e.idempotencyKey === input.idempotencyKey,
    );
    if (existing) return Promise.resolve({ record: existing, created: false });
    const record: EmissionRecord = {
      ...input,
      id: randomUUID(),
      receivedAt: this.now(),
      updatedAt: this.now(),
      rulesMatched: 0,
      recipients: 0,
      deliveries: {},
      evaluation: [],
      error: null,
    };
    this.emissions.push(record);
    return Promise.resolve({ record, created: true });
  }
  findEmission(id: string) {
    return Promise.resolve(this.emissions.find((e) => e.id === id) ?? null);
  }
  listEmissions(f: EmissionFilter) {
    const rows = this.emissions.filter(
      (e) =>
        (!f.eventKey || e.eventKey === f.eventKey) &&
        (!f.source || e.source === f.source) &&
        (!f.status || e.status === f.status) &&
        (!f.resourceType || e.resourceType === f.resourceType) &&
        (!f.resourceId || e.resourceId === f.resourceId) &&
        (!f.from || e.receivedAt >= f.from) &&
        (!f.to || e.receivedAt <= f.to),
    );
    const sorted = [...rows].sort(
      (a, b) => b.receivedAt.getTime() - a.receivedAt.getTime() || (a.id < b.id ? 1 : -1),
    );
    const cursor = f.cursor;
    return Promise.resolve(
      sorted
        .filter(
          (r) =>
            !cursor ||
            r.receivedAt < cursor.createdAt ||
            (r.receivedAt.getTime() === cursor.createdAt.getTime() && r.id < cursor.id),
        )
        .slice(0, f.limit),
    );
  }
  queueEmission(id: string, rulesMatched: number, recipients: number) {
    const e = this.emissions.find((x) => x.id === id);
    const ok = !!e && e.status === 'PROCESSING';
    if (ok) Object.assign(e, { status: 'QUEUED', rulesMatched, recipients, updatedAt: this.now() });
    return Promise.resolve(ok);
  }
  claimEmission(id: string) {
    const e = this.emissions.find((x) => x.id === id);
    const ok = !!e && e.status === 'QUEUED';
    if (ok) Object.assign(e, { status: 'PROCESSING', updatedAt: this.now() });
    return Promise.resolve(ok);
  }
  listQueuedEmissionIds(limit: number) {
    return Promise.resolve(
      this.emissions
        .filter((e) => e.status === 'QUEUED')
        .slice(0, limit)
        .map((e) => e.id),
    );
  }
  finishEmission(id: string, result: EmissionResult) {
    const e = this.emissions.find((x) => x.id === id && x.status === 'PROCESSING');
    if (e) {
      Object.assign(e, result, {
        error: result.error ?? null,
        pendingInput: null,
        updatedAt: this.now(),
      });
    }
    return Promise.resolve();
  }
  requeueStuckEmissions(before: Date) {
    const rows = this.emissions.filter((e) => e.status === 'PROCESSING' && e.updatedAt < before);
    for (const e of rows) e.status = 'QUEUED';
    return Promise.resolve(rows.length);
  }
  purgeEmissions(before: Date) {
    const count = this.emissions.length;
    this.emissions = this.emissions.filter(
      (e) => !(e.receivedAt < before && !['QUEUED', 'PROCESSING'].includes(e.status)),
    );
    return Promise.resolve(count - this.emissions.length);
  }

  // ---- preferencias y dispositivos ----
  listDisabledChannels(eventKey: string, userIds: readonly string[]) {
    const out: { userId: string; channel: ChannelKey }[] = [];
    for (const userId of userIds) {
      for (const p of this.prefs.get(userId) ?? []) {
        if (p.eventKey === eventKey && !p.enabled) out.push({ userId, channel: p.channel });
      }
    }
    return Promise.resolve(out);
  }
  listPreferences(userId: string) {
    return Promise.resolve([...(this.prefs.get(userId) ?? [])]);
  }
  setPreferences(userId: string, items: readonly PreferenceRecord[]) {
    const current = (this.prefs.get(userId) ?? []).filter(
      (p) => !items.some((i) => i.eventKey === p.eventKey && i.channel === p.channel),
    );
    this.prefs.set(userId, [...current, ...items]);
    return Promise.resolve();
  }
  touchDevice(userId: string, hash: string, label: string | null, max: number) {
    const list = this.devices.get(userId) ?? [];
    const knownBefore = list.length;
    const found = list.find((d) => d.hash === hash);
    if (found) {
      found.lastSeenAt = this.now();
      return Promise.resolve({ isNew: false, knownBefore });
    }
    list.push({ hash, label, lastSeenAt: this.now() });
    list.sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
    this.devices.set(userId, list.slice(0, max));
    return Promise.resolve({ isNew: true, knownBefore });
  }
  purgeDevices(before: Date) {
    let count = 0;
    for (const [user, list] of this.devices) {
      const keep = list.filter((d) => d.lastSeenAt >= before);
      count += list.length - keep.length;
      this.devices.set(user, keep);
    }
    return Promise.resolve(count);
  }
}
