import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { isSafeActionUrl } from '../common/url.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { MessageService } from '../messages/message.service.js';
import type { ChannelKey } from '../repository/content.repository.js';
import { type EventRecord, MessagingRepository } from '../repository/messaging.repository.js';
import { evaluateConditions } from './conditions.js';
import { normalizePath, setPath } from './paths.js';
import { type ResolvedRecipients, RuleRecipients } from './recipients.js';
import type { RuleCreateInput, RuleDraftInput, RulePatchInput } from './rule.dto.js';
import { type ChannelPreview, RuleEngine, withoutPlaceholders } from './rule-engine.js';
import type { NewRule, RulePatch, RuleRecord } from './rule.types.js';
import { buildScope } from './scope.js';

export const PREVIEW_SAMPLE_SIZE = 20;

function actionOf(out: ChannelPreview): { label: string; url: string } | undefined {
  return out.source !== 'none' && out.actionLabel && out.actionUrl
    ? { label: out.actionLabel, url: out.actionUrl }
    : undefined;
}

export function toRuleView(r: RuleRecord, event?: Pick<EventRecord, 'name' | 'source'> | null) {
  return {
    id: r.id,
    eventKey: r.eventKey,
    eventName: event?.name ?? null,
    eventSource: event?.source ?? null,
    name: r.name,
    description: r.description,
    active: r.active,
    priority: r.priority,
    conditions: r.conditions,
    recipients: r.recipients,
    excludeActor: r.excludeActor,
    excludeUserIds: r.excludeUserIds,
    channels: r.channels.length > 0 ? r.channels : null,
    templateOverrides: r.templateOverrides,
    content: r.content,
    action: r.action,
    category: r.category,
    severity: r.severity,
    throttle: r.throttle,
    version: r.version,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

interface Sample {
  context: Record<string, unknown>;
  actor?: { id: string; display?: string | undefined } | undefined;
  resource?: { type: string; id: string } | undefined;
  locale?: string | undefined;
}

/** Contexto de ejemplo a partir de los `sample` del contextSchema del evento. */
export function sampleContext(event: Pick<EventRecord, 'contextSchema'>): Record<string, unknown> {
  const context: Record<string, unknown> = {};
  for (const field of event.contextSchema) {
    if (field.sample !== undefined) setPath(context, field.path, field.sample);
  }
  return context;
}

@Injectable()
export class RuleService {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly engine: RuleEngine,
    private readonly recipients: RuleRecipients,
    private readonly messages: MessageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---- CRUD ----

  async list(filter: {
    eventKey?: string | undefined;
    active?: boolean | undefined;
    source?: string | undefined;
  }) {
    const [rules, events] = await Promise.all([
      this.repo.listRules({
        ...(filter.eventKey ? { eventKey: filter.eventKey } : {}),
        ...(filter.active === undefined ? {} : { active: filter.active }),
      }),
      this.repo.listEvents(),
    ]);
    const byKey = new Map(events.map((e) => [e.key, e]));
    const items = rules
      .filter((r) => !filter.source || byKey.get(r.eventKey)?.source === filter.source)
      .map((r) => toRuleView(r, byKey.get(r.eventKey)));
    return { items };
  }

  async get(id: string) {
    const rule = await this.find(id);
    return toRuleView(rule, await this.repo.findEventByKey(rule.eventKey));
  }

  async create(input: RuleCreateInput, actor: string) {
    const event = await this.eventOr422(input.eventKey);
    await this.assertRoom(event.key);
    const record = this.toNewRule(input, actor);
    this.assertValid(record, event);
    return toRuleView(await this.repo.createRule(record), event);
  }

  async update(
    id: string,
    input: RulePatchInput,
    expectedVersion: number | undefined,
    actor: string,
  ) {
    const current = await this.find(id);
    const event = await this.eventOr422(current.eventKey);
    const { version: _version, ...fields } = input;
    const patch = this.toPatch(fields);
    this.assertValid({ ...current, ...patch }, event);
    const updated = await this.repo.updateRule(id, patch, expectedVersion, actor);
    if (updated === 'conflict')
      throw new ConflictException('La regla cambió: recargar y reintentar');
    if (!updated) throw new NotFoundException('Regla no encontrada');
    return toRuleView(updated, event);
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repo.deleteRule(id))) throw new NotFoundException('Regla no encontrada');
    // Si era una regla por defecto, queda marcada como borrada a propósito: no se vuelve a sembrar.
    await this.repo.markRuleSeedDeleted(id);
  }

  /** Copia inactiva de la regla (para editar sin tocar la original). */
  async duplicate(id: string, actor: string) {
    const source = await this.find(id);
    const event = await this.eventOr422(source.eventKey);
    await this.assertRoom(event.key);
    const { id: _id, version: _v, createdAt: _c, updatedAt: _u, updatedBy: _ub, ...copy } = source;
    const created = await this.repo.createRule({
      ...copy,
      name: `${source.name} (copia)`.slice(0, 120),
      active: false,
      createdBy: actor,
    });
    return toRuleView(created, event);
  }

  /** Activa o desactiva; sin `active` alterna el estado actual. */
  async toggle(id: string, active: boolean | undefined, actor: string) {
    const current = await this.find(id);
    const updated = await this.repo.updateRule(
      id,
      { active: active ?? !current.active },
      undefined,
      actor,
    );
    if (!updated || updated === 'conflict') throw new NotFoundException('Regla no encontrada');
    return toRuleView(updated, await this.repo.findEventByKey(updated.eventKey));
  }

  // ---- vista previa y prueba ----

  /** Evalúa una regla (guardada o borrador) contra un contexto de ejemplo, sin enviar nada. */
  async preview(input: {
    ruleId?: string | undefined;
    rule?: RuleDraftInput | undefined;
    eventKey?: string | undefined;
    context: Record<string, unknown>;
    actor?: Sample['actor'];
    resource?: Sample['resource'];
    locale?: string | undefined;
  }) {
    const { rule, event } = await this.ruleForPreview(input);
    const scope = this.scopeFor(event, input);
    const trace = evaluateConditions(rule.conditions, scope);
    const warnings: string[] = [];
    let resolved: ResolvedRecipients | null = null;
    try {
      resolved = await this.recipients.resolve(rule, scope);
      warnings.push(...resolved.warnings);
    } catch (error) {
      warnings.push(`recipients_error:${error instanceof Error ? error.message : 'error interno'}`);
    }
    const rendered: Record<string, unknown> = {};
    for (const channel of this.engine.channelsOf(rule, event)) {
      const out = await this.engine.previewChannel(rule, event, channel, {
        scope,
        locale: input.locale,
      });
      rendered[channel] = out;
      for (const w of out.warnings) warnings.push(`${channel}:${w}`);
    }
    return {
      matched: trace.matched,
      conditionTrace: trace,
      recipients: {
        count: resolved?.userIds.length ?? 0,
        sample: resolved?.userIds.slice(0, PREVIEW_SAMPLE_SIZE) ?? [],
        bySpec: resolved?.bySpec ?? [],
      },
      rendered,
      warnings: [...new Set(warnings)],
    };
  }

  /** La regla guardada o el borrador (validado como un alta) con su evento. */
  private async ruleForPreview(input: {
    ruleId?: string | undefined;
    rule?: RuleDraftInput | undefined;
    eventKey?: string | undefined;
  }): Promise<{ rule: RuleRecord; event: EventRecord }> {
    if (input.ruleId) {
      const rule = await this.find(input.ruleId);
      if (input.eventKey && input.eventKey !== rule.eventKey) {
        throw new UnprocessableEntityException('eventKey no coincide con el de la regla');
      }
      return { rule, event: await this.eventOr422(rule.eventKey) };
    }
    const draft = input.rule as RuleDraftInput;
    const key = draft.eventKey ?? input.eventKey;
    if (!key) throw new UnprocessableEntityException('Falta eventKey');
    const event = await this.eventOr422(key);
    const record = this.toNewRule({ ...draft, eventKey: key }, 'draft');
    this.assertValid(record, event);
    const now = new Date();
    const rule = {
      ...record,
      id: 'draft',
      version: 0,
      updatedBy: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    return { rule, event };
  }

  /** Alcance de una muestra; sin contexto se usan los `sample` del contextSchema del evento. */
  private scopeFor(event: EventRecord, sample: Sample) {
    return buildScope(event, {
      ...(sample.actor ? { actor: sample.actor } : {}),
      ...(sample.resource ? { resource: sample.resource } : {}),
      context: Object.keys(sample.context).length > 0 ? sample.context : sampleContext(event),
    });
  }

  /** Envía la regla SÓLO al operador actual por inbox, marcada `[TEST]` (no evalúa condiciones ni throttle). */
  async test(id: string, input: Sample, operatorId: string) {
    const rule = await this.find(id);
    const event = await this.eventOr422(rule.eventKey);
    const scope = this.scopeFor(event, input);
    const out = await this.engine.previewChannel(rule, event, 'inbox', {
      scope,
      locale: input.locale,
    });
    const problem =
      out.warnings.find((w) => w.startsWith('template_error:')) ??
      (out.source === 'none'
        ? 'La regla no tiene contenido para el canal inbox (plantilla o contenido inline)'
        : undefined);
    if (problem) throw new UnprocessableEntityException(problem);
    const action = actionOf(out);
    const subject = `[TEST] ${out.subject}`.slice(0, 998);
    const { result } = await this.messages.send(
      {
        channel: 'inbox',
        userIds: [operatorId],
        subject,
        text: out.text,
        category: rule.category ?? event.category,
        severity: rule.severity ?? event.severity,
        data: { eventKey: event.key, ruleId: rule.id, test: true },
        ...(action ? { actionLabel: action.label, actionUrl: action.url } : {}),
      },
      `rule-test:${randomUUID()}`,
      { callerId: `admin:${operatorId}`, sourceService: 'admin', userReference: operatorId },
    );
    return {
      messageId: result.id,
      status: result.status,
      rendered: {
        subject,
        text: out.text,
        actionLabel: action?.label ?? null,
        actionUrl: action?.url ?? null,
      },
      warnings: out.warnings,
    };
  }

  // ---- validación y conversión ----

  private async find(id: string): Promise<RuleRecord> {
    const rule = await this.repo.findRule(id);
    if (!rule) throw new NotFoundException('Regla no encontrada');
    return rule;
  }

  private async eventOr422(key: string): Promise<EventRecord> {
    const event = await this.repo.findEventByKey(key);
    if (!event) throw new UnprocessableEntityException(`Evento desconocido: ${key}`);
    return event;
  }

  private async assertRoom(eventKey: string): Promise<void> {
    const max = this.config.messaging.rules.maxPerEvent;
    if ((await this.repo.listRules({ eventKey })).length >= max) {
      throw new UnprocessableEntityException(
        `El evento ya tiene el máximo de ${max} reglas (RULES_MAX_PER_EVENT)`,
      );
    }
  }

  /** Reglas que dependen del evento y de la configuración: rutas del contexto y URLs de la acción. */
  private assertValid(
    rule: Pick<NewRule, 'recipients' | 'action' | 'channels' | 'templateOverrides'>,
    event: Pick<EventRecord, 'contextSchema'>,
  ): void {
    const problems: string[] = [];
    const known = new Set(event.contextSchema.map((f) => normalizePath(f.path)));
    if (known.size > 0) {
      for (const spec of rule.recipients) {
        if (spec.type === 'context' && !known.has(normalizePath(spec.path))) {
          problems.push(
            `recipients: la ruta "${spec.path}" no existe en el contextSchema del evento`,
          );
        }
      }
    }
    const hosts = this.config.messaging.actionUrlAllowedHosts;
    for (const [field, template] of [
      ['urlTemplate', rule.action?.urlTemplate],
      ['link', rule.action?.link],
    ] as const) {
      if (template && !isSafeActionUrl(withoutPlaceholders(template), hosts)) {
        problems.push(
          `action.${field}: URL no permitida (ruta relativa /ruta o https a un host de ACTION_URL_ALLOWED_HOSTS)`,
        );
      }
    }
    if (problems.length > 0) throw new UnprocessableEntityException(problems);
  }

  private toNewRule(
    input: RuleCreateInput | (RuleDraftInput & { eventKey: string }),
    actor: string,
  ): NewRule {
    return {
      eventKey: input.eventKey,
      name: input.name,
      description: input.description ?? null,
      active: input.active ?? true,
      priority: input.priority ?? 100,
      conditions: input.conditions ?? null,
      recipients: input.recipients,
      excludeActor: input.excludeActor ?? true,
      excludeUserIds: input.excludeUserIds ?? [],
      channels: [...new Set<ChannelKey>(input.channels ?? [])],
      templateOverrides: input.templateOverrides ?? null,
      content: input.content ?? null,
      action: input.action ?? null,
      category: input.category ?? null,
      severity: input.severity ?? null,
      throttle: input.throttle ?? null,
      createdBy: actor,
    };
  }

  private toPatch(fields: Omit<RulePatchInput, 'version'>): RulePatch {
    const { channels, ...rest } = fields;
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rest)) if (value !== undefined) patch[key] = value;
    if (channels !== undefined) patch['channels'] = [...new Set<ChannelKey>(channels ?? [])];
    return patch as RulePatch;
  }
}
