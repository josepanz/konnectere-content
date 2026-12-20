import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';
import { MessagingRepository } from '../repository/messaging.repository.js';
import { DEFAULT_RULES, type DefaultRule, SEED_ACTOR } from './default-rules.js';
import { deepEqual } from './paths.js';
import type { RuleRecord } from './rule.types.js';

/** Advisory lock de la siembra (junto a PURGE 7340112, BROADCAST 7340113, EMISSION 7340114 y SMS_STATUS 7340116). */
export const SEED_LOCK_ID = 7_340_115;
const LOCK_TRIES = 5;
const LOCK_WAIT_MS = 100;

/** Campos que define el seed (lo que se compara y se actualiza). */
const seeded = (r: Pick<RuleRecord, keyof DefaultRule['rule']>): unknown => ({
  name: r.name,
  active: r.active,
  recipients: r.recipients,
  content: r.content,
  action: r.action,
  severity: r.severity,
  category: r.category,
  excludeActor: r.excludeActor,
  channels: r.channels,
});

/** Siembra idempotente de reglas por defecto. */
@Injectable()
export class RuleSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(RuleSeeder.name);

  constructor(
    private readonly repo: MessagingRepository,
    private readonly content: ContentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Al arrancar: siembra las reglas de los eventos que ya existen. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.messaging.rules.seedDefaults) return;
    try {
      for (const key of new Set(DEFAULT_RULES.map((d) => d.eventKey))) await this.seedRules(key);
    } catch (error) {
      this.logger.warn(
        `No se pudieron sembrar las reglas por defecto: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Siembra las reglas por defecto de un evento (si existe). Crea las que faltan, actualiza las sembradas que nadie
   * editó y no toca las que el operador editó ni re-crea las que borró. Devuelve cuántas creó o actualizó.
   */
  async seedRules(eventKey: string): Promise<number> {
    if (!this.config.messaging.rules.seedDefaults) return 0;
    const defaults = DEFAULT_RULES.filter((d) => d.eventKey === eventKey);
    if (defaults.length === 0 || !(await this.repo.findEventByKey(eventKey))) return 0;
    const done = await this.withLock(async () => {
      let changed = 0;
      for (const d of defaults) changed += await this.seedOne(d);
      return changed;
    });
    return done ?? 0;
  }

  /**
   * Restauración explícita (la pide un operador): vuelve a crear las reglas por defecto que faltan —borradas o nunca
   * sembradas— del evento o de todos los eventos existentes. No toca las que existen. Idempotente.
   */
  async restore(actor: string, eventKey?: string) {
    const defaults = DEFAULT_RULES.filter((d) => !eventKey || d.eventKey === eventKey);
    const restored: { eventKey: string; seedKey: string; ruleId: string; name: string }[] = [];
    await this.withLock(async () => {
      for (const d of defaults) {
        if (!(await this.repo.findEventByKey(d.eventKey))) continue;
        if (!(await this.missing(d))) continue;
        const rule = await this.create(d, actor);
        restored.push({
          eventKey: d.eventKey,
          seedKey: d.seedKey,
          ruleId: rule.id,
          name: rule.name,
        });
      }
      return 0;
    });
    return { restored };
  }

  /** Eventos que tienen reglas por defecto. */
  hasDefaults(eventKey: string): boolean {
    return DEFAULT_RULES.some((d) => d.eventKey === eventKey);
  }

  private async withLock(fn: () => Promise<number>): Promise<number | null> {
    for (let attempt = 0; attempt < LOCK_TRIES; attempt += 1) {
      let result = 0;
      const ran = await this.content.tryWithAdvisoryLock(SEED_LOCK_ID, async () => {
        result = await fn();
      });
      if (ran) return result;
      await sleep(LOCK_WAIT_MS);
    }
    return null;
  }

  /** ¿Falta la regla por defecto (borrada o nunca sembrada)? */
  private async missing(d: DefaultRule): Promise<boolean> {
    const mark = await this.repo.findRuleSeed(d.eventKey, d.seedKey);
    if (mark) return !(await this.repo.findRule(mark.ruleId));
    return !(await this.legacy(d));
  }

  private async create(d: DefaultRule, actor: string): Promise<RuleRecord> {
    const created = await this.repo.createRule({
      ...d.rule,
      eventKey: d.eventKey,
      createdBy: actor,
    });
    await this.repo.setRuleSeed(d.eventKey, d.seedKey, created.id);
    return created;
  }

  private async seedOne(d: DefaultRule): Promise<number> {
    const mark = await this.repo.findRuleSeed(d.eventKey, d.seedKey);
    const current = mark ? await this.repo.findRule(mark.ruleId) : await this.legacy(d);
    if (!current) {
      if (mark) {
        // Borrada a propósito: se respeta (sólo `restore` la vuelve a crear).
        if (!mark.deletedAt) await this.repo.markRuleSeedDeleted(mark.ruleId);
        return 0;
      }
      await this.create(d, SEED_ACTOR);
      return 1;
    }
    if (mark?.ruleId !== current.id) await this.repo.setRuleSeed(d.eventKey, d.seedKey, current.id);
    const untouched = current.createdBy === SEED_ACTOR && current.version === 1;
    if (!untouched || deepEqual(seeded(current), seeded({ ...d.rule } as RuleRecord))) return 0;
    const updated = await this.repo.updateRule(current.id, d.rule, current.version, SEED_ACTOR);
    return updated && updated !== 'conflict' ? 1 : 0;
  }

  /** Regla sembrada por una versión anterior (sin marca): mismo evento, creada por el seed y con el mismo nombre. */
  private async legacy(d: DefaultRule): Promise<RuleRecord | null> {
    const rules = await this.repo.listRules({ eventKey: d.eventKey });
    return rules.find((r) => r.createdBy === SEED_ACTOR && r.name === d.rule.name) ?? null;
  }
}
