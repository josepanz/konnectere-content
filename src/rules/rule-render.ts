import { Inject, Injectable } from '@nestjs/common';
import { isSafeActionUrl } from '../common/url.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import type { ChannelKey } from '../repository/content.repository.js';
import type { EventRecord } from '../repository/messaging.repository.js';
import { TemplateService } from '../templates/template.service.js';
import type { RuleRecord } from './rule.types.js';
import type { RuleScope } from './scope.js';
import { renderHtmlBody, renderVars } from './vars.js';

/** Contenido de un canal ya renderizado con las variables del evento (igual para todos los destinatarios). */
export interface RenderedChannel {
  source: 'template' | 'inline';
  templateKey?: string;
  subject: string;
  text: string;
  html?: string;
  actionLabel?: string;
  actionUrl?: string;
  link?: string;
  warnings: string[];
}

/** Vista previa de un canal: lo renderizado o `none` si la regla no tiene contenido para él. */
export type ChannelPreview =
  RenderedChannel | { source: 'none'; subject: ''; text: ''; warnings: string[] };

/** Sustituye cada `{{...}}` por `x` para validar la forma de una URL con variables. */
export const withoutPlaceholders = (template: string): string =>
  template.replace(/\{\{[^{}]{1,200}\}\}/g, 'x');

const noteMissing = (warnings: string[], r: { missing: string[]; invalid: string[] }): void => {
  for (const m of r.missing) warnings.push(`missing:${m}`);
  for (const m of r.invalid) warnings.push(`invalid:${m}`);
};

/** Render de contenido y acción de una regla (valores escapados por canal, URLs validadas). */
@Injectable()
export class RuleRenderer {
  constructor(
    private readonly templates: TemplateService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Acción (`label`, `url`, `link`) con variables url-encoded y validada contra `ACTION_URL_ALLOWED_HOSTS`. */
  renderAction(rule: RuleRecord, scope: RuleScope) {
    const warnings: string[] = [];
    const hosts = this.config.messaging.actionUrlAllowedHosts;
    const safe = (template: string | undefined, what: 'action_url' | 'link') => {
      if (!template) return undefined;
      const rendered = renderVars(template, scope, 'url');
      noteMissing(warnings, rendered);
      const broken = rendered.missing.length > 0 || rendered.invalid.length > 0;
      if (broken || !isSafeActionUrl(rendered.output, hosts)) {
        warnings.push(`${what}_dropped`);
        return undefined;
      }
      return rendered.output;
    };
    const url = safe(rule.action?.urlTemplate, 'action_url');
    const link = safe(rule.action?.link, 'link');
    const label = rule.action?.label
      ? renderVars(rule.action.label, scope, 'line').output.slice(0, 40)
      : undefined;
    return {
      ...(url && label ? { actionLabel: label, actionUrl: url } : {}),
      ...(link ? { link } : {}),
      warnings,
    };
  }

  /**
   * Contenido de un canal. Prioridad: plantilla de la regla > plantilla del evento para el canal > contenido inline
   * de la regla. `null` si no hay ninguno (el canal se omite con `no_content`).
   */
  renderChannel(
    rule: RuleRecord,
    event: EventRecord,
    channel: ChannelKey,
    scope: RuleScope,
  ): RenderedChannel | null {
    const { warnings, ...actionFields } = this.renderAction(rule, scope);
    const templateKey = rule.templateOverrides?.[channel] ?? event.templates[channel];
    if (templateKey) {
      return { source: 'template', templateKey, subject: '', text: '', ...actionFields, warnings };
    }
    if (!rule.content) return null;
    const subjectSource = rule.content.subject ?? event.name;
    const textSource = rule.content.text ?? subjectSource;
    const subject = renderVars(subjectSource, scope, 'line');
    const text = renderVars(textSource, scope, 'text');
    noteMissing(warnings, subject);
    noteMissing(warnings, text);
    return {
      source: 'inline',
      subject: subject.output.trim() || event.name,
      text: text.output.trim() || event.name,
      ...(channel === 'email' ? { html: renderHtmlBody(textSource, scope).output } : {}),
      ...actionFields,
      warnings,
    };
  }

  /** Vista previa de lo que saldría por un canal (las plantillas se renderizan con el servicio de plantillas). */
  async previewChannel(
    rule: RuleRecord,
    event: EventRecord,
    channel: ChannelKey,
    view: { scope: RuleScope; locale?: string | undefined },
  ): Promise<ChannelPreview> {
    const { scope, locale } = view;
    const rendered = this.renderChannel(rule, event, channel, scope);
    if (!rendered) return { source: 'none', subject: '', text: '', warnings: ['no_content'] };
    if (rendered.source === 'inline') return rendered;
    try {
      const content = await this.templates.render({
        key: rendered.templateKey as string,
        channel,
        locale,
        data: scope,
      });
      return {
        ...rendered,
        subject: content.subject ?? '',
        text: content.text,
        ...(content.html ? { html: content.html } : {}),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error interno';
      return { ...rendered, warnings: [...rendered.warnings, `template_error:${reason}`] };
    }
  }
}
