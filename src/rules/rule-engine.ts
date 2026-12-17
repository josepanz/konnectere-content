import { Injectable } from '@nestjs/common';
import type { ChannelKey } from '../repository/content.repository.js';
import type { EventRecord } from '../repository/messaging.repository.js';
import { type ConditionTrace, evaluateConditions } from './conditions.js';
import { type DeliveryContext, RuleDelivery } from './rule-delivery.js';
import { type ChannelPreview, RuleRenderer } from './rule-render.js';
import { type ResolvedRecipients, RuleRecipients } from './recipients.js';
import type { RuleEvaluation, RuleRecord } from './rule.types.js';
import type { RuleScope } from './scope.js';

export type { DeliveryContext } from './rule-delivery.js';
export type { ChannelPreview, RenderedChannel } from './rule-render.js';
export { withoutPlaceholders } from './rule-render.js';

/** Resultado de evaluar una regla contra un evento: condiciones, destinatarios y advertencias (no envía nada). */
export interface RulePlan {
  rule: RuleRecord;
  matched: boolean;
  trace: ConditionTrace;
  recipients: ResolvedRecipients | null;
  warnings: string[];
  error?: string;
}

/** Fachada del motor: evaluar (condiciones + destinatarios), previsualizar y entregar una regla. */
@Injectable()
export class RuleEngine {
  constructor(
    private readonly recipients: RuleRecipients,
    private readonly renderer: RuleRenderer,
    private readonly delivery: RuleDelivery,
  ) {}

  /** Condiciones + destinatarios de una regla. Nunca lanza: un fallo queda en `error`. */
  async plan(rule: RuleRecord, scope: RuleScope): Promise<RulePlan> {
    const trace = evaluateConditions(rule.conditions, scope);
    if (!trace.matched) return { rule, matched: false, trace, recipients: null, warnings: [] };
    try {
      const recipients = await this.recipients.resolve(rule, scope);
      return { rule, matched: true, trace, recipients, warnings: recipients.warnings };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error interno';
      return { rule, matched: true, trace, recipients: null, warnings: [], error: reason };
    }
  }

  /** Canales de la regla (o, si no define, los del evento). */
  channelsOf(rule: RuleRecord, event: EventRecord): ChannelKey[] {
    return rule.channels.length > 0 ? rule.channels : event.defaultChannels;
  }

  previewChannel(
    rule: RuleRecord,
    event: EventRecord,
    channel: ChannelKey,
    view: { scope: RuleScope; locale?: string | undefined },
  ): Promise<ChannelPreview> {
    return this.renderer.previewChannel(rule, event, channel, view);
  }

  deliver(plan: RulePlan, event: EventRecord, ctx: DeliveryContext): Promise<RuleEvaluation> {
    return this.delivery.deliver(plan, event, this.channelsOf(plan.rule, event), ctx);
  }
}
