import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { decodeCursor, encodeCursor } from '../repository/content.repository.js';
import { type EventRecord, MessagingRepository } from '../repository/messaging.repository.js';
import type { EmitInput } from './rule.dto.js';
import { depthOf } from './paths.js';
import { redactContext } from './redact.js';
import { RuleEngine, type RulePlan } from './rule-engine.js';
import type {
  ChannelCounts,
  Deliveries,
  EmissionInput,
  EmissionRecord,
  EmissionResult,
  RuleEvaluation,
  RuleRecord,
} from './rule.types.js';
import { buildScope } from './scope.js';

/** Id fijo del advisory lock de la cola de emisiones (junto a PURGE 7_340_112 y BROADCAST 7_340_113). */
export const EMISSION_LOCK_ID = 7_340_114;
const CONTEXT_MAX_DEPTH = 8;

export interface EmitResponse {
  emissionId: string;
  status: EmissionRecord['status'];
  rulesMatched: number;
  recipients: number;
  deliveries: Deliveries;
  replayed: boolean;
  error?: string;
}

export function toEmissionSummary(r: EmissionRecord) {
  return {
    id: r.id,
    source: r.source,
    eventKey: r.eventKey,
    status: r.status,
    actorId: r.actorId,
    resourceType: r.resourceType,
    resourceId: r.resourceId,
    occurredAt: r.occurredAt.toISOString(),
    receivedAt: r.receivedAt.toISOString(),
    rulesMatched: r.rulesMatched,
    recipients: r.recipients,
    deliveries: r.deliveries,
    error: r.error,
    traceId: r.traceId,
  };
}

const toEmissionInput = (input: EmitInput): EmissionInput => ({
  ...(input.actor ? { actor: input.actor } : {}),
  ...(input.resource ? { resource: input.resource } : {}),
  context: input.context,
  occurredAt: (input.occurredAt ?? new Date()).toISOString(),
  ...(input.locale ? { locale: input.locale } : {}),
});

const sumDeliveries = (evaluations: RuleEvaluation[]): Deliveries => {
  const total: Deliveries = {};
  for (const e of evaluations) {
    for (const [channel, counts] of Object.entries(e.deliveries) as [string, ChannelCounts][]) {
      const t = ((total as Record<string, ChannelCounts>)[channel] ??= {
        sent: 0,
        skipped: 0,
        failed: 0,
      });
      t.sent += counts.sent;
      t.skipped += counts.skipped;
      t.failed += counts.failed;
    }
  }
  return total;
};

function statusOf(evaluations: RuleEvaluation[]): EmissionResult['status'] {
  const matched = evaluations.filter((e) => e.matched);
  if (matched.length === 0) return 'NO_RULES';
  const counts = Object.values(sumDeliveries(matched)) as ChannelCounts[];
  const sent = counts.reduce((n, c) => n + c.sent, 0);
  const failed = counts.reduce((n, c) => n + c.failed, 0) + matched.filter((e) => e.error).length;
  if (failed === 0) return 'PROCESSED';
  return sent > 0 ? 'PARTIAL' : 'FAILED';
}

/**
 * Flujo de `emit`: valida, resuelve el evento y sus reglas, registra la emisión (idempotente por source + clave)
 * y la procesa en línea; si el volumen supera `EVENT_SYNC_MAX_RECIPIENTS` la deja en cola para el job
 * (reclamo condicional QUEUED -> PROCESSING, seguro entre réplicas).
 */
@Injectable()
export class EmissionService {
  private readonly logger = new Logger(EmissionService.name);

  constructor(
    private readonly repo: MessagingRepository,
    private readonly engine: RuleEngine,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** `source` de un servicio M2M: su alias de eventos o, por defecto, su propio id. */
  sourceOf(serviceId: string): string {
    return this.config.messaging.rules.sourceAliases.get(serviceId) ?? serviceId;
  }

  async emit(
    input: EmitInput,
    idempotencyKey: string,
    service: { id: string },
    meta: { requestId?: string | undefined } = {},
  ): Promise<EmitResponse> {
    const rules = this.config.messaging.rules;
    if (!rules.enabled) {
      throw new ServiceUnavailableException(
        'El motor de reglas está deshabilitado (RULES_ENGINE_ENABLED)',
      );
    }
    this.assertContext(input.context);
    const source = this.sourceOf(service.id);
    const event = await this.eventFor(input.eventKey, source);
    const active = await this.repo.listActiveRules(event.key, rules.maxPerEvent);
    const emission = toEmissionInput(input);
    const { record, created } = await this.repo.insertEmission({
      source,
      eventKey: event.key,
      idempotencyKey,
      actorId: input.actor?.id ?? null,
      resourceType: input.resource?.type ?? null,
      resourceId: input.resource?.id ?? null,
      context: redactContext(input.context) as Record<string, unknown>,
      pendingInput: active.length > 0 ? emission : null,
      occurredAt: new Date(emission.occurredAt),
      traceId: meta.requestId ?? null,
      status: active.length > 0 ? 'PROCESSING' : 'NO_RULES',
    });
    if (!created) {
      if (record.eventKey !== event.key) {
        throw new ConflictException('La Idempotency-Key ya se usó con otro evento');
      }
      return this.response(record, true);
    }
    if (active.length === 0) return this.response(record, false);
    return this.process({ record, event, rules: active, input: emission, mode: 'inline' });
  }

  /** El evento debe existir, estar activo y pertenecer al productor que lo emite. */
  private async eventFor(eventKey: string, source: string): Promise<EventRecord> {
    const event = await this.repo.findEventByKey(eventKey);
    if (!event?.active) throw new NotFoundException('Evento desconocido o inactivo');
    if (event.source !== source) {
      throw new ForbiddenException(
        `El evento ${event.key} no pertenece a ${source}: sólo su productor puede emitirlo`,
      );
    }
    return event;
  }

  /** Tamaño y profundidad del contexto (el cuerpo ya viene validado como objeto). */
  private assertContext(context: Record<string, unknown>): void {
    const max = this.config.messaging.rules.contextMaxBytes;
    if (Buffer.byteLength(JSON.stringify(context)) > max) {
      throw new PayloadTooLargeException(
        `El contexto supera ${max} bytes (EVENT_CONTEXT_MAX_BYTES)`,
      );
    }
    if (depthOf(context) > CONTEXT_MAX_DEPTH) {
      throw new UnprocessableEntityException(
        `El contexto supera ${CONTEXT_MAX_DEPTH} niveles de anidamiento`,
      );
    }
  }

  private response(r: EmissionRecord, replayed: boolean): EmitResponse {
    return {
      emissionId: r.id,
      status: r.status,
      rulesMatched: r.rulesMatched,
      recipients: r.recipients,
      deliveries: r.deliveries,
      replayed,
      ...(r.error ? { error: r.error } : {}),
    };
  }

  /** Evalúa y entrega. En línea, si el volumen es grande, pasa la emisión a la cola y responde `QUEUED`. */
  private async process(run: {
    record: EmissionRecord;
    event: EventRecord;
    rules: RuleRecord[];
    input: EmissionInput;
    mode: 'inline' | 'job';
  }): Promise<EmitResponse> {
    const { record, event, rules, input, mode } = run;
    try {
      const scope = buildScope(event, input);
      const plans: RulePlan[] = [];
      for (const rule of rules) plans.push(await this.engine.plan(rule, scope));
      const matched = plans.filter((p) => p.matched);
      const union = new Set(matched.flatMap((p) => p.recipients?.userIds ?? []));

      if (mode === 'inline' && union.size > this.config.messaging.rules.syncMaxRecipients) {
        if (await this.repo.queueEmission(record.id, matched.length, union.size)) {
          return {
            emissionId: record.id,
            status: 'QUEUED',
            rulesMatched: matched.length,
            recipients: union.size,
            deliveries: {},
            replayed: false,
          };
        }
      }
      const ctx = {
        emissionId: record.id,
        source: record.source,
        scope,
        input,
        caller: {
          callerId: `events:${record.source}`,
          sourceService: record.source,
          ...(input.actor ? { userReference: input.actor.id.slice(0, 128) } : {}),
          ...(record.traceId ? { requestId: record.traceId } : {}),
        },
        now: new Date(),
      };
      const evaluation: RuleEvaluation[] = [];
      for (const plan of plans) evaluation.push(await this.deliverSafely(plan, event, ctx));
      const result: EmissionResult = {
        status: statusOf(evaluation),
        rulesMatched: evaluation.filter((e) => e.matched).length,
        recipients: union.size,
        deliveries: sumDeliveries(evaluation),
        evaluation,
      };
      await this.repo.finishEmission(record.id, result);
      return {
        emissionId: record.id,
        status: result.status,
        rulesMatched: result.rulesMatched,
        recipients: result.recipients,
        deliveries: result.deliveries,
        replayed: false,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error interno';
      this.logger.error(`Emisión ${record.id} falló: ${reason}`);
      await this.repo.finishEmission(record.id, {
        status: 'FAILED',
        rulesMatched: 0,
        recipients: 0,
        deliveries: {},
        evaluation: [],
        error: reason,
      });
      return {
        emissionId: record.id,
        status: 'FAILED',
        rulesMatched: 0,
        recipients: 0,
        deliveries: {},
        replayed: false,
        error: reason,
      };
    }
  }

  private async deliverSafely(
    plan: RulePlan,
    event: EventRecord,
    ctx: Parameters<RuleEngine['deliver']>[2],
  ): Promise<RuleEvaluation> {
    try {
      return await this.engine.deliver(plan, event, ctx);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error interno';
      this.logger.error(`Regla ${plan.rule.id} falló en la emisión ${ctx.emissionId}: ${reason}`);
      return {
        ruleId: plan.rule.id,
        ruleName: plan.rule.name,
        matched: plan.matched,
        conditionTrace: plan.trace,
        recipients: {
          count: plan.recipients?.userIds.length ?? 0,
          bySpec: plan.recipients?.bySpec ?? [],
        },
        deliveries: {},
        skipReasons: {},
        warnings: plan.warnings,
        error: reason,
      };
    }
  }

  // ---- cola ----

  /** Procesa las emisiones en cola (las que superaron el tope en línea) y reencola las colgadas. */
  async runQueue(now = new Date()): Promise<{ processed: number; requeued: number }> {
    const requeued = await this.repo.requeueStuckEmissions(
      new Date(now.getTime() - this.config.messaging.scheduler.stuckMs),
    );
    let processed = 0;
    for (const id of await this.repo.listQueuedEmissionIds(20)) {
      if (!(await this.repo.claimEmission(id))) continue;
      await this.runClaimed(id);
      processed += 1;
    }
    return { processed, requeued };
  }

  private async runClaimed(id: string): Promise<void> {
    const record = await this.repo.findEmission(id);
    if (!record) return;
    const fail = (error: string) =>
      this.repo.finishEmission(id, {
        status: 'FAILED',
        rulesMatched: 0,
        recipients: 0,
        deliveries: {},
        evaluation: [],
        error,
      });
    const event = await this.repo.findEventByKey(record.eventKey);
    if (!record.pendingInput || !event) {
      return fail(!event ? 'El evento ya no existe' : 'La emisión no conserva su entrada');
    }
    const rules = await this.repo.listActiveRules(
      event.key,
      this.config.messaging.rules.maxPerEvent,
    );
    await this.process({ record, event, rules, input: record.pendingInput, mode: 'job' });
  }

  /** Borra emisiones terminadas anteriores a la retención y ventanas de throttle vencidas. */
  async purge(now = new Date()): Promise<{ emissions: number; throttles: number }> {
    const cutoff = new Date(
      now.getTime() - this.config.messaging.rules.emissionRetentionDays * 86_400_000,
    );
    return {
      emissions: await this.repo.purgeEmissions(cutoff),
      throttles: await this.repo.purgeThrottles(now),
    };
  }

  // ---- consultas (admin) ----

  async list(filter: {
    eventKey?: string | undefined;
    source?: string | undefined;
    status?: EmissionRecord['status'] | undefined;
    resourceType?: string | undefined;
    resourceId?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    cursor?: string | undefined;
    limit: number;
  }) {
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) throw new UnprocessableEntityException('cursor inválido');
    const rows = await this.repo.listEmissions({
      limit: filter.limit + 1,
      ...(filter.eventKey ? { eventKey: filter.eventKey } : {}),
      ...(filter.source ? { source: filter.source } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.resourceType ? { resourceType: filter.resourceType } : {}),
      ...(filter.resourceId ? { resourceId: filter.resourceId } : {}),
      ...(filter.from ? { from: filter.from } : {}),
      ...(filter.to ? { to: filter.to } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map(toEmissionSummary),
      nextCursor:
        rows.length > filter.limit && last
          ? encodeCursor({ createdAt: last.receivedAt, id: last.id })
          : null,
    };
  }

  async get(id: string) {
    const record = await this.repo.findEmission(id);
    if (!record) throw new NotFoundException('Emisión no encontrada');
    return { ...toEmissionSummary(record), context: record.context, evaluation: record.evaluation };
  }
}
