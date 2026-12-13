import type { MessageRecord } from '../repository/content.repository.js';
import type { MessageResult } from './message.dto.js';

/** `true` si el mensaje pasó por el proveedor `log`: quedó registrado pero NO salió a ningún destinatario. */
export const isSimulated = (provider: string | null): boolean =>
  provider !== null && provider.split(',').includes('log');

export const toResult = (record: MessageRecord, replayed: boolean): MessageResult => ({
  id: record.id,
  channel: record.channel,
  status: record.status,
  provider: record.provider,
  simulated: isSimulated(record.provider),
  idempotencyKey: record.idempotencyKey,
  error: record.error,
  replayed,
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
});

export function toSummary(record: MessageRecord) {
  return {
    id: record.id,
    channel: record.channel,
    provider: record.provider,
    simulated: isSimulated(record.provider),
    status: record.status,
    sourceService: record.sourceService,
    userReference: record.userReference,
    requestId: record.requestId,
    recipient: record.recipient,
    templateKey: record.templateKey,
    contentPolicy: record.contentPolicy,
    hasContent: record.contentEnc !== null,
    contentExpiresAt: record.contentExpiresAt?.toISOString() ?? null,
    error: record.error,
    deliveryState: record.deliveryState,
    deliveredAt: record.deliveredAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
