import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { MessagingRepository } from '../repository/messaging.repository.js';
import { DEFAULT_EVENTS } from './default-rules.js';

const SEED_ACTOR = 'system:seed';

/** Siembra idempotente de reglas por defecto: sólo cuando el evento se acaba de crear. */
@Injectable()
export class RuleSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(RuleSeeder.name);

  constructor(
    private readonly repo: MessagingRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.messaging.rules.seedDefaults) return;
    try {
      for (const { event } of DEFAULT_EVENTS) {
        const created = await this.repo.createEvent({ ...event, createdBy: SEED_ACTOR });
        if (created) await this.seedRules(created.key);
      }
    } catch (error) {
      this.logger.warn(
        `No se pudieron sembrar las reglas por defecto: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /** Crea las reglas por defecto de un evento recién creado (si el catálogo tiene alguna). */
  async seedRules(eventKey: string): Promise<number> {
    if (!this.config.messaging.rules.seedDefaults) return 0;
    const entry = DEFAULT_EVENTS.find((d) => d.event.key === eventKey);
    if (!entry) return 0;
    for (const rule of entry.rules) {
      await this.repo.createRule({ ...rule, eventKey, createdBy: SEED_ACTOR });
    }
    return entry.rules.length;
  }
}
