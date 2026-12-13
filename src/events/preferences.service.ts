import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { ChannelKey } from '../repository/content.repository.js';
import { MessagingRepository } from '../repository/messaging.repository.js';

export interface PreferenceItem {
  eventKey: string;
  name: string;
  description: string;
  category: string;
  mandatory: boolean;
  channels: { channel: ChannelKey; enabled: boolean; locked: boolean }[];
}

/** Preferencias de canal por usuario sobre el catálogo de eventos; los obligatorios no se pueden desactivar. */
@Injectable()
export class PreferencesService {
  constructor(private readonly repo: MessagingRepository) {}

  async get(userId: string): Promise<{ items: PreferenceItem[] }> {
    const [events, prefs] = await Promise.all([
      this.repo.listEvents(),
      this.repo.listPreferences(userId),
    ]);
    return {
      items: events
        .filter((e) => e.active)
        .map((e) => ({
          eventKey: e.key,
          name: e.name,
          description: e.description,
          category: e.category,
          mandatory: e.mandatory,
          channels: e.defaultChannels.map((channel) => ({
            channel,
            locked: e.mandatory,
            enabled:
              e.mandatory ||
              prefs.find((p) => p.eventKey === e.key && p.channel === channel)?.enabled !== false,
          })),
        })),
    };
  }

  async set(
    userId: string,
    items: readonly { eventKey: string; channel: ChannelKey; enabled: boolean }[],
  ) {
    const events = new Map((await this.repo.listEvents()).map((e) => [e.key, e]));
    for (const item of items) {
      const event = events.get(item.eventKey);
      if (!event?.active) {
        throw new UnprocessableEntityException(`Evento desconocido: ${item.eventKey}`);
      }
      if (!event.defaultChannels.includes(item.channel)) {
        throw new UnprocessableEntityException(
          `El evento ${item.eventKey} no usa el canal ${item.channel}`,
        );
      }
      if (event.mandatory && !item.enabled) {
        throw new UnprocessableEntityException(
          `El evento ${item.eventKey} es obligatorio y no se puede desactivar`,
        );
      }
    }
    await this.repo.setPreferences(userId, items);
    return this.get(userId);
  }
}
