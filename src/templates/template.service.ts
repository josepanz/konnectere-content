import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  UnprocessableEntityException,
} from '@nestjs/common';
import { htmlToText, renderTemplate, TemplateRenderError } from '../common/render.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  type ChannelKey,
  ContentRepository,
  type LayoutRecord,
} from '../repository/content.repository.js';
import { DEFAULT_LAYOUT, SEED_TEMPLATES } from './seed.js';

export interface RenderedContent {
  subject?: string;
  html?: string;
  text: string;
  templateKey: string;
  templateVersion: number;
  locale: string;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Envuelve el cuerpo HTML con el layout de la marca (cabecera/pie/colores). */
export function wrapWithLayout(
  bodyHtml: string,
  layout: LayoutRecord,
  data: Record<string, unknown>,
): string {
  const color = (value: string, fallback: string) => (HEX_COLOR.test(value) ? value : fallback);
  const bg = color(layout.backgroundColor, '#f4f4f5');
  const text = color(layout.textColor, '#18181b');
  const header = renderTemplate(layout.headerHtml, { brandName: layout.name, ...data }, 'html');
  const footer = renderTemplate(layout.footerHtml, { brandName: layout.name, ...data }, 'html');
  return [
    '<!doctype html><html><body style="margin:0;padding:0;background:',
    bg,
    ';color:',
    text,
    ';font-family:Arial,Helvetica,sans-serif">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">',
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff">',
    `<tr><td style="padding:16px 24px;border-bottom:3px solid ${color(layout.primaryColor, '#2563eb')}">${header}</td></tr>`,
    `<tr><td style="padding:24px">${bodyHtml}</td></tr>`,
    `<tr><td style="padding:16px 24px;font-size:12px;color:#71717a">${footer}</td></tr>`,
    '</table></td></tr></table></body></html>',
  ].join('');
}

@Injectable()
export class TemplateService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TemplateService.name);

  constructor(
    private readonly repo: ContentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.seedDefaultTemplates) {
      try {
        await this.seed();
      } catch (error) {
        // La base puede no estar lista aún: el seed no debe impedir el arranque (health/ready lo reflejará).
        this.logger.warn(
          `No se pudo sembrar plantillas: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /**
   * Inserta layout y plantillas por defecto que falten (idempotente; no pisa ediciones). Una plantilla ya existente en
   * cualquier versión (aunque esté desactivada) cuenta como presente. Tolera la carrera entre réplicas que arrancan a la
   * vez: si otra insertó la misma fila, el insert duplicado se ignora y se sigue con el resto.
   */
  async seed(): Promise<number> {
    let created = 0;
    if (!(await this.repo.findLayoutByBrand(this.config.defaultBrandId))) {
      const layout = { ...DEFAULT_LAYOUT, brandId: this.config.defaultBrandId };
      if (await this.seedOnce('layout', () => this.repo.createLayout(layout))) created += 1;
    }
    for (const template of SEED_TEMPLATES) {
      const existing = await this.repo.listTemplates({
        key: template.key,
        channel: template.channel,
      });
      if (existing.some((t) => t.locale === template.locale)) continue;
      const label = `${template.key}/${template.channel}/${template.locale}`;
      if (await this.seedOnce(label, () => this.repo.createTemplate(template))) created += 1;
    }
    return created;
  }

  /** Un insert del seed que falla (carrera con otra réplica: ya existe) se registra y no corta el resto. */
  private async seedOnce(label: string, insert: () => Promise<unknown>): Promise<boolean> {
    try {
      return Boolean(await insert());
    } catch (error) {
      this.logger.warn(
        `Seed de ${label} omitido: ${error instanceof Error ? error.message : error}`,
      );
      return false;
    }
  }

  /** Busca la versión activa en `locale`, luego en el locale por defecto. */
  async resolve(key: string, channel: ChannelKey, locale?: string) {
    const wanted = locale ?? this.config.defaultLocale;
    const found =
      (await this.repo.findActiveTemplate(key, channel, wanted)) ??
      (wanted === this.config.defaultLocale
        ? null
        : await this.repo.findActiveTemplate(key, channel, this.config.defaultLocale));
    if (!found) {
      throw new UnprocessableEntityException(
        `Plantilla "${key}" (${channel}) no encontrada o inactiva`,
      );
    }
    return found;
  }

  async render(input: {
    key: string;
    channel: ChannelKey;
    locale?: string | undefined;
    brandId?: string | undefined;
    data: Record<string, unknown>;
  }): Promise<RenderedContent> {
    const template = await this.resolve(input.key, input.channel, input.locale);
    return this.renderContent(template, input, {
      key: template.key,
      version: template.version,
      locale: template.locale,
    });
  }

  /**
   * Previsualiza un borrador sin persistir nada: mismo escape por contexto y mismo layout de marca
   * que el envío real. `templateKey` queda vacío y `templateVersion` en 0.
   */
  async renderDraft(input: {
    channel: ChannelKey;
    locale?: string | undefined;
    brandId?: string | undefined;
    subject?: string | null | undefined;
    bodyHtml?: string | null | undefined;
    bodyText?: string | null | undefined;
    data: Record<string, unknown>;
  }): Promise<RenderedContent> {
    return this.renderContent(
      {
        subject: input.subject ?? null,
        bodyHtml: input.bodyHtml ?? null,
        bodyText: input.bodyText ?? '',
      },
      input,
      { key: '', version: 0, locale: input.locale ?? this.config.defaultLocale },
    );
  }

  private async renderContent(
    template: { subject: string | null; bodyHtml: string | null; bodyText: string },
    request: { channel: ChannelKey; data: Record<string, unknown>; brandId?: string | undefined },
    meta: { key: string; version: number; locale: string },
  ): Promise<RenderedContent> {
    const { channel, data, brandId } = request;
    try {
      const subject = template.subject
        ? renderTemplate(template.subject, data, 'subject')
        : undefined;
      let html: string | undefined;
      let text: string;
      if (channel === 'email' && template.bodyHtml) {
        const body = renderTemplate(template.bodyHtml, data, 'html');
        const layout =
          (await this.repo.findLayoutByBrand(brandId ?? this.config.defaultBrandId)) ??
          (await this.repo.findLayoutByBrand(this.config.defaultBrandId));
        html = layout ? wrapWithLayout(body, layout, data) : body;
        text = template.bodyText
          ? renderTemplate(template.bodyText, data, 'text')
          : htmlToText(body);
      } else {
        text = renderTemplate(template.bodyText, data, 'text');
      }
      return {
        ...(subject !== undefined ? { subject } : {}),
        ...(html !== undefined ? { html } : {}),
        text,
        templateKey: meta.key,
        templateVersion: meta.version,
        locale: meta.locale,
      };
    } catch (error) {
      if (error instanceof TemplateRenderError)
        throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
}
