import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import type { DeviceSeenInput } from '../events/event.dto.js';
import { EventService } from '../events/event.service.js';
import type { CallerContext } from '../messages/message.service.js';
import { MessagingRepository } from '../repository/messaging.repository.js';

export const NEW_DEVICE_EVENT = 'security.new-device';

/** Enmascara el último octeto IPv4 / el último grupo IPv6 (no se guarda ni se envía la IP completa). */
export function maskIp(ip: string): string {
  if (ip.includes(':')) return `${ip.split(':').slice(0, -1).join(':')}:xxxx`;
  return `${ip.split('.').slice(0, 3).join('.')}.x`;
}

@Injectable()
export class DeviceService {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly events: EventService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  fingerprintHash(fingerprint: string): string {
    return createHmac('sha256', this.config.messaging.devices.pepper)
      .update(fingerprint)
      .digest('hex');
  }

  /**
   * Registra la visita de un dispositivo. Si la huella no se conocía (y el usuario ya tenía otros, salvo
   * `DEVICE_ALERT_FIRST_LOGIN`), dispara el evento de seguridad `security.new-device` de forma idempotente.
   */
  async seen(input: DeviceSeenInput, caller: CallerContext) {
    const hash = this.fingerprintHash(input.fingerprint);
    const { devices } = this.config.messaging;
    const { isNew, knownBefore } = await this.repo.touchDevice(
      input.userId,
      hash,
      input.label ?? null,
      devices.maxPerUser,
    );
    if (!isNew) return { newDevice: false, alerted: false };
    if (knownBefore === 0 && !devices.alertFirstLogin) return { newDevice: true, alerted: false };
    await this.events.notifyUser(
      {
        eventKey: NEW_DEVICE_EVENT,
        userId: input.userId,
        ...(input.contact ? { contact: input.contact } : {}),
        ...(input.locale ? { locale: input.locale } : {}),
        templateData: {
          device: input.label ?? 'dispositivo desconocido',
          ip: input.ip ? maskIp(input.ip) : '',
          when: new Date().toISOString(),
        },
      },
      `device-new:${input.userId}:${hash.slice(0, 32)}`,
      caller,
    );
    return { newDevice: true, alerted: true };
  }
}
