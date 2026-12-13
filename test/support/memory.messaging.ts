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
} from '../../src/repository/messaging.repository.js';

type Versioned<T> = T | 'conflict' | null;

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

  // ---- preferencias y dispositivos ----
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
