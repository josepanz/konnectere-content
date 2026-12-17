import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import type {
  EmissionFilter,
  EmissionRecord,
  EmissionResult,
  NewEmission,
  NewRule,
  RulePatch,
  RuleRecord,
} from '../rules/rule.types.js';
import type { ChannelKey } from './content.repository.js';
import { MessagingRepository, type Versioned } from './messaging.repository.js';
import { channelFromDb } from './prisma-mappers.js';
import { jsonValue, ruleData, toEmission, toRule } from './prisma-rules.mappers.js';

export const isCode = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/** Reglas de notificación, emisiones de eventos, throttle y preferencias por canal (parte Prisma del puerto). */
export abstract class PrismaRulesRepository extends MessagingRepository {
  constructor(protected readonly prisma: PrismaClient) {
    super();
  }

  // ---- reglas ----
  async createRule(input: NewRule): Promise<RuleRecord> {
    const row = await this.prisma.notificationRule.create({
      data: {
        ...ruleData(input),
        eventKey: input.eventKey,
        name: input.name,
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      },
    });
    return toRule(row);
  }
  async findRule(id: string): Promise<RuleRecord | null> {
    const row = await this.prisma.notificationRule.findUnique({ where: { id } });
    return row ? toRule(row) : null;
  }
  async listRules(filter: { eventKey?: string; active?: boolean }): Promise<RuleRecord[]> {
    const rows = await this.prisma.notificationRule.findMany({
      where: {
        ...(filter.eventKey ? { eventKey: filter.eventKey } : {}),
        ...(filter.active === undefined ? {} : { active: filter.active }),
      },
      orderBy: [{ eventKey: 'asc' }, { priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toRule);
  }
  async listActiveRules(eventKey: string, limit: number): Promise<RuleRecord[]> {
    const rows = await this.prisma.notificationRule.findMany({
      where: { eventKey, active: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(toRule);
  }
  async updateRule(
    id: string,
    patch: RulePatch,
    expectedVersion: number | undefined,
    actor: string,
  ): Promise<Versioned<RuleRecord>> {
    return this.versioned(
      () =>
        this.prisma.notificationRule.updateMany({
          where: { id, ...(expectedVersion ? { version: expectedVersion } : {}) },
          data: { ...ruleData(patch), updatedBy: actor, version: { increment: 1 } },
        }),
      () => this.findRule(id),
    );
  }
  async deleteRule(id: string): Promise<boolean> {
    const { count } = await this.prisma.notificationRule.deleteMany({ where: { id } });
    return count > 0;
  }
  async findRuleSeed(
    eventKey: string,
    seedKey: string,
  ): Promise<{ ruleId: string; deletedAt: Date | null } | null> {
    const row = await this.prisma.ruleSeed.findUnique({
      where: { eventKey_seedKey: { eventKey, seedKey } },
    });
    return row ? { ruleId: row.ruleId, deletedAt: row.deletedAt } : null;
  }
  async setRuleSeed(eventKey: string, seedKey: string, ruleId: string): Promise<void> {
    await this.prisma.ruleSeed.upsert({
      where: { eventKey_seedKey: { eventKey, seedKey } },
      create: { eventKey, seedKey, ruleId },
      update: { ruleId, deletedAt: null },
    });
  }
  async markRuleSeedDeleted(ruleId: string): Promise<void> {
    await this.prisma.ruleSeed.updateMany({
      where: { ruleId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
  async countRulesByEvent(): Promise<Map<string, { total: number; active: number }>> {
    const rows = await this.prisma.notificationRule.groupBy({
      by: ['eventKey', 'active'],
      _count: { _all: true },
    });
    const out = new Map<string, { total: number; active: number }>();
    for (const r of rows) {
      const entry = out.get(r.eventKey) ?? { total: 0, active: 0 };
      entry.total += r._count._all;
      if (r.active) entry.active += r._count._all;
      out.set(r.eventKey, entry);
    }
    return out;
  }
  async claimThrottle(
    ruleId: string,
    keys: readonly string[],
    windowMs: number,
    now: Date,
  ): Promise<string[]> {
    const expiresAt = new Date(now.getTime() + windowMs);
    const allowed: string[] = [];
    const BATCH = 50;
    for (let i = 0; i < keys.length; i += BATCH) {
      const slice = keys.slice(i, i + BATCH);
      const results = await Promise.all(
        slice.map(async (key) => {
          try {
            await this.prisma.ruleThrottle.create({ data: { ruleId, key, expiresAt } });
            return true;
          } catch (error) {
            if (!isCode(error, 'P2002')) throw error;
            // Ya había una ventana: sólo se renueva si venció (UPDATE condicional, atómico).
            const { count } = await this.prisma.ruleThrottle.updateMany({
              where: { ruleId, key, expiresAt: { lte: now } },
              data: { expiresAt },
            });
            return count > 0;
          }
        }),
      );
      slice.forEach((key, index) => {
        if (results[index]) allowed.push(key);
      });
    }
    return allowed;
  }
  async purgeThrottles(now: Date): Promise<number> {
    const { count } = await this.prisma.ruleThrottle.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return count;
  }

  // ---- emisiones ----
  async insertEmission(input: NewEmission): Promise<{ record: EmissionRecord; created: boolean }> {
    try {
      const row = await this.prisma.eventEmission.create({
        data: {
          source: input.source,
          eventKey: input.eventKey,
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          context: jsonValue(input.context),
          ...(input.pendingInput ? { pendingInput: jsonValue(input.pendingInput) } : {}),
          occurredAt: input.occurredAt,
          status: input.status,
          traceId: input.traceId,
        },
      });
      return { record: toEmission(row), created: true };
    } catch (error) {
      if (!isCode(error, 'P2002')) throw error;
      const row = await this.prisma.eventEmission.findUniqueOrThrow({
        where: {
          source_idempotencyKey: { source: input.source, idempotencyKey: input.idempotencyKey },
        },
      });
      return { record: toEmission(row), created: false };
    }
  }
  async findEmission(id: string): Promise<EmissionRecord | null> {
    const row = await this.prisma.eventEmission.findUnique({ where: { id } });
    return row ? toEmission(row) : null;
  }
  async listEmissions(f: EmissionFilter): Promise<EmissionRecord[]> {
    const rows = await this.prisma.eventEmission.findMany({
      where: {
        ...(f.eventKey ? { eventKey: f.eventKey } : {}),
        ...(f.source ? { source: f.source } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.resourceType ? { resourceType: f.resourceType } : {}),
        ...(f.resourceId ? { resourceId: f.resourceId } : {}),
        ...(f.from || f.to
          ? {
              receivedAt: {
                ...(f.from ? { gte: f.from } : {}),
                ...(f.to ? { lte: f.to } : {}),
              },
            }
          : {}),
        ...(f.cursor
          ? {
              OR: [
                { receivedAt: { lt: f.cursor.createdAt } },
                { receivedAt: f.cursor.createdAt, id: { lt: f.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: f.limit,
    });
    return rows.map(toEmission);
  }
  async queueEmission(id: string, rulesMatched: number, recipients: number): Promise<boolean> {
    const { count } = await this.prisma.eventEmission.updateMany({
      where: { id, status: 'PROCESSING' },
      data: { status: 'QUEUED', rulesMatched, recipients },
    });
    return count > 0;
  }
  async claimEmission(id: string): Promise<boolean> {
    const { count } = await this.prisma.eventEmission.updateMany({
      where: { id, status: 'QUEUED' },
      data: { status: 'PROCESSING' },
    });
    return count > 0;
  }
  async listQueuedEmissionIds(limit: number): Promise<string[]> {
    const rows = await this.prisma.eventEmission.findMany({
      where: { status: 'QUEUED' },
      orderBy: { receivedAt: 'asc' },
      select: { id: true },
      take: limit,
    });
    return rows.map((r) => r.id);
  }
  async finishEmission(id: string, result: EmissionResult): Promise<void> {
    await this.prisma.eventEmission.updateMany({
      where: { id, status: 'PROCESSING' },
      data: {
        status: result.status,
        rulesMatched: result.rulesMatched,
        recipients: result.recipients,
        deliveries: jsonValue(result.deliveries),
        evaluation: jsonValue(result.evaluation),
        error: result.error ? result.error.slice(0, 500) : null,
        pendingInput: Prisma.DbNull,
      },
    });
  }
  async requeueStuckEmissions(beforeDate: Date): Promise<number> {
    const { count } = await this.prisma.eventEmission.updateMany({
      where: { status: 'PROCESSING', updatedAt: { lt: beforeDate } },
      data: { status: 'QUEUED' },
    });
    return count;
  }
  async purgeEmissions(beforeDate: Date): Promise<number> {
    const { count } = await this.prisma.eventEmission.deleteMany({
      where: {
        receivedAt: { lt: beforeDate },
        status: { in: ['PROCESSED', 'PARTIAL', 'FAILED', 'NO_RULES'] },
      },
    });
    return count;
  }

  async listDisabledChannels(
    eventKey: string,
    userIds: readonly string[],
  ): Promise<{ userId: string; channel: ChannelKey }[]> {
    const out: { userId: string; channel: ChannelKey }[] = [];
    const CHUNK = 1000;
    for (let i = 0; i < userIds.length; i += CHUNK) {
      const rows = await this.prisma.notificationPreference.findMany({
        where: {
          eventKey,
          enabled: false,
          userId: { in: userIds.slice(i, i + CHUNK) as string[] },
        },
        select: { userId: true, channel: true },
      });
      out.push(
        ...rows.map((r) => ({ userId: r.userId, channel: channelFromDb(r.channel) as ChannelKey })),
      );
    }
    return out;
  }

  /** Ejecuta un `updateMany` versionado y distingue "no existe" de "versión distinta". */
  protected async versioned<T>(
    run: () => Promise<{ count: number }>,
    reload: () => Promise<T | null>,
  ): Promise<Versioned<T>> {
    const { count } = await run();
    const current = await reload();
    if (count > 0) return current;
    return current === null ? null : 'conflict';
  }
}
