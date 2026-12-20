import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { classifySmsStatus } from '../channels/sms.providers.js';
import { ChannelRegistry } from '../channels/registry.js';
import type { SmsDeliveryStatus } from '../channels/types.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository, type MessageRecord } from '../repository/content.repository.js';

export const SMS_STATUS_LOCK_ID = 7_340_116;

/** Estado de entrega de SMS: consulta periódica al proveedor y webhook; ambos actualizan el ledger. */
@Injectable()
export class SmsStatusService {
  constructor(
    private readonly repo: ContentRepository,
    private readonly registry: ChannelRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Consulta los SMS aceptados con entrega pendiente, bajo advisory lock (una sola réplica por vez). */
  async poll(now = new Date()): Promise<{ ran: boolean; checked: number; updated: number }> {
    const report = { ran: false, checked: 0, updated: 0 };
    const { maxAgeMs, minIntervalMs } = this.config.messaging.smsStatus;
    report.ran = await this.repo.tryWithAdvisoryLock(SMS_STATUS_LOCK_ID, async () => {
      const rows = await this.repo.listSmsAwaitingStatus({
        since: new Date(now.getTime() - maxAgeMs),
        checkedBefore: new Date(now.getTime() - minIntervalMs),
        limit: 100,
      });
      for (const message of rows) {
        const provider = this.registry.smsProvider(message.provider);
        if (!provider?.status || !message.providerMessageId) continue;
        report.checked += 1;
        const status = await provider
          .status(message.providerMessageId)
          .catch(() => 'unknown' as const);
        if (await this.apply(message, status, now)) report.updated += 1;
      }
    });
    return report;
  }

  /** Webhook: el valor de estado crudo del proveedor se clasifica con `SMS_HTTP_STATUS_DELIVERED/_FAILED`. */
  async webhook(providerMessageId: string, rawStatus: string, now = new Date()) {
    const message = await this.repo.findMessageByProviderId(providerMessageId);
    if (message?.channel !== 'sms') throw new NotFoundException('Mensaje no encontrado');
    const status = classifySmsStatus(rawStatus, this.config.messaging.smsStatus.http);
    await this.apply(message, status, now);
    const current = await this.repo.findMessage(message.id);
    return { id: message.id, deliveryState: current?.deliveryState ?? null };
  }

  /** `true` si el estado cambió a uno final. Un estado final no se pisa. */
  private async apply(
    message: MessageRecord,
    status: SmsDeliveryStatus,
    now: Date,
  ): Promise<boolean> {
    if (message.deliveryState === 'DELIVERED' || message.deliveryState === 'FAILED') return false;
    if (status === 'delivered') {
      await this.repo.updateMessage(message.id, {
        deliveryState: 'DELIVERED',
        deliveredAt: now,
        deliveryCheckedAt: now,
      });
      return true;
    }
    if (status === 'failed') {
      await this.repo.updateMessage(message.id, {
        deliveryState: 'FAILED',
        deliveryCheckedAt: now,
        error: 'entrega fallida (según el proveedor)',
      });
      return true;
    }
    await this.repo.updateMessage(message.id, { deliveryCheckedAt: now });
    return false;
  }
}
