import type { Prisma } from '../generated/prisma/client.js';
import type { ChannelKey } from './content.repository.js';
import type {
  AnnouncementRecord,
  BroadcastRecord,
  ContentFields,
  EventRecord,
  Selector,
  TargetType,
} from './messaging.repository.js';
import { channelFromDb, severityFromDb, severityToDb } from './prisma-mappers.js';

type BroadcastRow = Prisma.BroadcastGetPayload<object>;
type AnnouncementRow = Prisma.AnnouncementGetPayload<object>;
type EventRow = Prisma.EventDefinitionGetPayload<object>;

const selectorsOf = (value: unknown): Selector[] =>
  Array.isArray(value) ? (value as Selector[]) : [];

/** Fila con contenido segmentado (broadcast o anuncio): normaliza severidad, tipo de destino y selectores. */
const withContent = <R extends { severity: string; targetType: string; selectors: unknown }>(
  r: R,
) => ({
  ...r,
  severity: severityFromDb(r.severity),
  targetType: r.targetType as TargetType,
  selectors: selectorsOf(r.selectors),
});

const toBroadcast = (r: BroadcastRow): BroadcastRecord => withContent(r);
const toAnnouncement = (r: AnnouncementRow): AnnouncementRecord => withContent(r);

const toEvent = (r: EventRow): EventRecord => ({
  ...r,
  severity: severityFromDb(r.severity),
  defaultChannels: r.defaultChannels.map((c) => channelFromDb(c) as ChannelKey),
  templates: (r.templates ?? {}) as EventRecord['templates'],
  contextSchema: (r.contextSchema ?? []) as unknown as EventRecord['contextSchema'],
});

/** Campos de contenido comunes a broadcasts y anuncios, listos para `create`. */
const contentData = (input: ContentFields) => ({
  title: input.title,
  body: input.body,
  severity: severityToDb(input.severity),
  link: input.link,
  actionLabel: input.actionLabel,
  actionUrl: input.actionUrl,
  imageKey: input.imageKey,
  targetType: input.targetType,
  selectors: input.selectors as unknown as Prisma.InputJsonValue,
  permission: input.permission,
  expireAt: input.expireAt,
});

/** Parche de actualización de contenido: serializa `selectors` y convierte la severidad. */
const patchData = <P extends { severity?: ContentFields['severity']; selectors?: Selector[] }>(
  patch: P,
) => {
  const { severity, selectors, ...rest } = patch;
  return {
    ...rest,
    ...(selectors ? { selectors: selectors as unknown as Prisma.InputJsonValue } : {}),
    ...(severity ? { severity: severityToDb(severity) } : {}),
  };
};

export const toMessagingRows = { toBroadcast, toAnnouncement, toEvent, contentData, patchData };
