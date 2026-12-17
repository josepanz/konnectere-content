import { createHash } from 'node:crypto';
import { HttpException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { SendMessageRequest } from '../messages/message.dto.js';
import { type CallerContext, MessageService } from '../messages/message.service.js';
import type { ChannelKey } from '../repository/content.repository.js';
import { type EventRecord, MessagingRepository } from '../repository/messaging.repository.js';
import type { RulePlan } from './rule-engine.js';
import { type RenderedChannel, RuleRenderer } from './rule-render.js';
import type {
  ChannelCounts,
  Deliveries,
  EmissionInput,
  RuleEvaluation,
  RuleRecord,
} from './rule.types.js';
import type { RuleScope } from './scope.js';

export interface DeliveryContext {
  emissionId: string;
  source: string;
  scope: RuleScope;
  input: EmissionInput;
  caller: CallerContext;
  now: Date;
}

const CHUNK = 1000;
const EMAIL_PARALLEL = 10;
const MAX_FAILURE_NOTES = 5;
const emailSchema = z.email();
const hash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 16);

/** Conteos por canal y motivos de omisión de una regla. */
class Tally {
  readonly deliveries: Deliveries = {};
  readonly skipReasons: Record<string, number> = {};
  readonly notes = new Set<string>();

  counts(channel: ChannelKey): ChannelCounts {
    const existing = this.deliveries[channel];
    if (existing) return existing;
    const fresh = { sent: 0, skipped: 0, failed: 0 };
    this.deliveries[channel] = fresh;
    return fresh;
  }
  skip(channel: ChannelKey, n: number, reason: string): void {
    if (n <= 0) return;
    this.counts(channel).skipped += n;
    this.skipReasons[reason] = (this.skipReasons[reason] ?? 0) + n;
  }
  sent(channel: ChannelKey, n: number): void {
    this.counts(channel).sent += n;
  }
  failed(channel: ChannelKey, n: number, reason: string): void {
    this.counts(channel).failed += n;
    if (this.notes.size < MAX_FAILURE_NOTES) this.notes.add(reason);
  }
}

/** Todo lo que un envío necesita saber de la regla, el canal y la emisión en curso. */
interface ChannelJob {
  rule: RuleRecord;
  event: EventRecord;
  channel: ChannelKey;
  rendered: RenderedChannel;
  ctx: DeliveryContext;
  tally: Tally;
}

/** Datos de contacto de un usuario: `context.contacts.<userId>` o, con un único destinatario, `context.contact`. */
function contactOf(
  context: Record<string, unknown>,
  userId: string,
  single: boolean,
): { email?: string; phone?: string } | undefined {
  const contacts = context['contacts'];
  const keyed =
    typeof contacts === 'object' && contacts !== null && Object.hasOwn(contacts, userId)
      ? (contacts as Record<string, unknown>)[userId]
      : undefined;
  const own = keyed ?? (single ? context['contact'] : undefined);
  if (typeof own !== 'object' || own === null) return undefined;
  const { email, phone } = own as { email?: unknown; phone?: unknown };
  return {
    ...(typeof email === 'string' ? { email } : {}),
    ...(typeof phone === 'string' ? { phone } : {}),
  };
}

/** Entrega de una regla: throttle, preferencias de canal, render y envío (idempotente por emisión + regla + canal). */
@Injectable()
export class RuleDelivery {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly messages: MessageService,
    private readonly renderer: RuleRenderer,
  ) {}

  /** Envía lo planeado de una regla; devuelve el detalle para el ledger. */
  async deliver(
    plan: RulePlan,
    event: EventRecord,
    channels: ChannelKey[],
    ctx: DeliveryContext,
  ): Promise<RuleEvaluation> {
    const { rule } = plan;
    const tally = new Tally();
    const warnings = [...plan.warnings];
    const evaluation: RuleEvaluation = {
      ruleId: rule.id,
      ruleName: rule.name,
      matched: plan.matched,
      conditionTrace: plan.trace,
      recipients: {
        count: plan.recipients?.userIds.length ?? 0,
        bySpec: plan.recipients?.bySpec ?? [],
      },
      deliveries: tally.deliveries,
      skipReasons: tally.skipReasons,
      warnings,
      ...(plan.error ? { error: plan.error } : {}),
    };
    if (!plan.matched || !plan.recipients) return evaluation;
    for (const channel of channels) tally.counts(channel);

    const all = plan.recipients.userIds;
    const users = await this.applyThrottle(rule, all, ctx);
    for (const channel of channels) tally.skip(channel, all.length - users.length, 'throttled');
    const disabled =
      event.mandatory || users.length === 0
        ? []
        : await this.repo.listDisabledChannels(event.key, users);

    for (const channel of channels) {
      const off = new Set(disabled.filter((d) => d.channel === channel).map((d) => d.userId));
      tally.skip(channel, off.size, 'preference_disabled');
      await this.deliverChannel(
        { rule, event, channel, ctx, tally },
        users.filter((u) => !off.has(u)),
        warnings,
      );
    }
    for (const note of tally.notes) warnings.push(`delivery_failed:${note}`);
    return evaluation;
  }

  private async deliverChannel(
    base: Omit<ChannelJob, 'rendered'>,
    targets: string[],
    warnings: string[],
  ): Promise<void> {
    if (targets.length === 0) return;
    const { rule, event, channel, ctx, tally } = base;
    const rendered = this.renderer.renderChannel(rule, event, channel, ctx.scope);
    if (!rendered) return tally.skip(channel, targets.length, 'no_content');
    for (const w of rendered.warnings) if (!warnings.includes(w)) warnings.push(w);
    const job: ChannelJob = { ...base, rendered };
    if (channel === 'inbox' || channel === 'push') await this.sendBulk(job, targets);
    else await this.sendEach(job, targets);
  }

  /** Ventana de throttle por destinatario (o destinatario + recurso); devuelve quienes pueden recibir. */
  private async applyThrottle(rule: RuleRecord, users: string[], ctx: DeliveryContext) {
    const throttle = rule.throttle;
    if (!throttle || users.length === 0) return users;
    const resourceId = ctx.input.resource?.id ?? '';
    const keyOf = (u: string) => (throttle.key === 'recipient' ? u : `${u}|${resourceId}`);
    const allowed = new Set(
      await this.repo.claimThrottle(
        rule.id,
        users.map(keyOf),
        throttle.windowSeconds * 1000,
        ctx.now,
      ),
    );
    return users.filter((u) => allowed.has(keyOf(u)));
  }

  /** Inbox y push: un mensaje por tanda de usuarios. */
  private async sendBulk(job: ChannelJob, users: string[]): Promise<void> {
    for (let i = 0; i < users.length; i += CHUNK) {
      const chunk = users.slice(i, i + CHUNK);
      const { rule, channel, ctx } = job;
      await this.send(job, {
        request: this.requestFor(job, { userIds: chunk }),
        key: `emit:${ctx.emissionId}:${rule.id}:${channel}:c${i / CHUNK}`,
        n: chunk.length,
      });
    }
  }

  /** Email y SMS: un mensaje por destinatario con contacto (`context.contacts.<id>` o `context.contact`). */
  private async sendEach(job: ChannelJob, users: string[]): Promise<void> {
    const { rule, channel, ctx, tally } = job;
    const jobs: { userId: string; to: string }[] = [];
    for (const userId of users) {
      const contact = contactOf(ctx.input.context, userId, users.length === 1);
      const to = channel === 'email' ? contact?.email : contact?.phone;
      if (!to) tally.skip(channel, 1, 'no_contact');
      else if (channel === 'email' && !emailSchema.safeParse(to).success) {
        tally.skip(channel, 1, 'invalid_contact');
      } else jobs.push({ userId, to });
    }
    for (let i = 0; i < jobs.length; i += EMAIL_PARALLEL) {
      await Promise.all(
        jobs.slice(i, i + EMAIL_PARALLEL).map((item) =>
          this.send(job, {
            request: this.requestFor(job, { to: item.to }),
            key: `emit:${ctx.emissionId}:${rule.id}:${channel}:${hash(item.userId)}`,
            n: 1,
          }),
        ),
      );
    }
  }

  private async send(
    job: ChannelJob,
    msg: { request: SendMessageRequest; key: string; n: number },
  ): Promise<void> {
    const { channel, tally, ctx } = job;
    try {
      const { result } = await this.messages.send(msg.request, msg.key, ctx.caller);
      if (result.status === 'ACCEPTED') return tally.sent(channel, msg.n);
      if (channel === 'push' && result.error === 'sin suscripciones push') {
        return tally.skip(channel, msg.n, 'no_subscription');
      }
      tally.failed(channel, msg.n, result.error ?? result.status.toLowerCase());
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 409) {
        return tally.skip(channel, msg.n, 'replayed_conflict');
      }
      const reason = error instanceof HttpException ? error.message : 'error interno';
      tally.failed(channel, msg.n, reason.slice(0, 200));
    }
  }

  /** Pedido de envío de un canal para uno o más destinatarios. */
  private requestFor(
    job: ChannelJob,
    target: { to?: string; userIds?: string[] },
  ): SendMessageRequest {
    const { channel, rendered, ctx } = job;
    const content =
      rendered.source === 'template'
        ? { template: rendered.templateKey as string, templateData: ctx.scope }
        : {
            subject: rendered.subject,
            text: rendered.text,
            ...(channel === 'email' && rendered.html ? { body: rendered.html } : {}),
          };
    return {
      channel,
      ...content,
      ...(ctx.input.locale ? { locale: ctx.input.locale } : {}),
      ...target,
      ...this.inboxFields(job),
    } as SendMessageRequest;
  }

  /** Categoría, severidad, datos y enlaces (sólo inbox y push). */
  private inboxFields({ rule, event, channel, rendered, ctx }: ChannelJob) {
    if (channel !== 'inbox' && channel !== 'push') return {};
    const inboxAction =
      channel === 'inbox' && rendered.actionUrl
        ? { actionLabel: rendered.actionLabel, actionUrl: rendered.actionUrl }
        : {};
    const pushLink = channel === 'push' ? rendered.actionUrl : undefined;
    const link = rendered.link ?? pushLink;
    return {
      category: rule.category ?? event.category,
      severity: rule.severity ?? event.severity,
      data: {
        eventKey: event.key,
        ruleId: rule.id,
        emissionId: ctx.emissionId,
        ...(ctx.input.resource ? { resource: ctx.input.resource } : {}),
      },
      ...inboxAction,
      ...(link ? { link } : {}),
    };
  }
}
