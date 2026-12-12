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

  /** Inserta layout y plantillas por defecto que falten (idempotente; no pisa ediciones). */
  async seed(): Promise<number> {
    let created = 0;
    if (!(await this.repo.findLayoutByBrand(this.config.defaultBrandId))) {
      await this.repo.upsertLayout({ ...DEFAULT_LAYOUT, brandId: this.config.defaultBrandId });
      created += 1;
    }
    for (const template of SEED_TEMPLATES) {
      if (!(await this.repo.findActiveTemplate(template.key, template.channel, template.locale))) {
        await this.repo.createTemplate(template);
        created += 1;
      }
    }
    return created;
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
    try {
      const subject = template.subject
        ? renderTemplate(template.subject, input.data, 'subject')
        : undefined;
      let html: string | undefined;
      let text: string;
      if (input.channel === 'email' && template.bodyHtml) {
        const body = renderTemplate(template.bodyHtml, input.data, 'html');
        const layout =
          (await this.repo.findLayoutByBrand(input.brandId ?? this.config.defaultBrandId)) ??
          (await this.repo.findLayoutByBrand(this.config.defaultBrandId));
        html = layout ? wrapWithLayout(body, layout, input.data) : body;
        text = template.bodyText
          ? renderTemplate(template.bodyText, input.data, 'text')
          : htmlToText(body);
      } else {
        text = renderTemplate(template.bodyText, input.data, 'text');
      }
      return {
        ...(subject !== undefined ? { subject } : {}),
        ...(html !== undefined ? { html } : {}),
        text,
        templateKey: template.key,
        templateVersion: template.version,
        locale: template.locale,
      };
    } catch (error) {
      if (error instanceof TemplateRenderError)
        throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
}
