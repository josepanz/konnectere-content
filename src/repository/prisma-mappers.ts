import type { PushSubscriptionJson } from '@konnectere/contracts';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  ChannelKey,
  Cursor,
  DeliveryStateKey,
  MessageRecord,
  NotificationRecord,
  PushSubscriptionRecord,
  SeverityKey,
  TemplateRecord,
} from './content.repository.js';

export const channelToDb = (c: ChannelKey) => c.toUpperCase() as 'EMAIL' | 'SMS' | 'PUSH' | 'INBOX';
export const channelFromDb = (c: string) => c.toLowerCase() as ChannelKey;
export const severityToDb = (s: SeverityKey) =>
  s.toUpperCase() as 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
export const severityFromDb = (s: string) => s.toLowerCase() as SeverityKey;
export const kindToDb = (k: 'webpush' | 'fcm') =>
  (k === 'webpush' ? 'WEBPUSH' : 'FCM') as 'WEBPUSH' | 'FCM';
export const kindFromDb = (k: string) => k.toLowerCase() as 'webpush' | 'fcm';

export type TemplateRow = Prisma.TemplateGetPayload<object>;
export type MessageRow = Prisma.MessageGetPayload<object>;
export type NotificationRow = Prisma.NotificationGetPayload<object>;
export type PushRow = Prisma.PushSubscriptionGetPayload<object>;

export const toTemplate = (r: TemplateRow): TemplateRecord => ({
  ...r,
  channel: channelFromDb(r.channel),
});
export const toMessage = (r: MessageRow): MessageRecord => ({
  ...r,
  channel: channelFromDb(r.channel),
  deliveryState: r.deliveryState as DeliveryStateKey | null,
});
export const toNotification = (r: NotificationRow): NotificationRecord => ({
  ...r,
  severity: severityFromDb(r.severity),
  data: (r.data as Record<string, unknown> | null) ?? null,
});
export const toPush = (r: PushRow): PushSubscriptionRecord => ({
  ...r,
  kind: kindFromDb(r.kind),
  subscription: (r.subscription as PushSubscriptionJson | null) ?? null,
});

/** Condición de keyset para orden (createdAt desc, id desc). */
export const before = (cursor: Cursor) => ({
  OR: [
    { createdAt: { lt: cursor.createdAt } },
    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
  ],
});
