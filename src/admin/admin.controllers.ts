import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME } from '../common/swagger.js';
import {
  CsrfGuard,
  CurrentSession,
  PermissionsGuard,
  RequirePermissions,
  SessionGuard,
  type StoredSession,
} from '@konnectere/bff-kit';
import { hasPermission } from '@konnectere/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { expectedVersion } from '../common/optimistic.js';
import { parseOrBadRequest } from '../common/zod.js';
import {
  broadcastSchema,
  broadcastToRequest,
  messageQuerySchema,
  type BroadcastResult,
} from '../messages/message.dto.js';
import { idempotencyKeyFrom } from '../messages/internal.controller.js';
import { MessageService } from '../messages/message.service.js';
import { ContentRepository } from '../repository/content.repository.js';
import { TemplateService } from '../templates/template.service.js';

const uuid = z.uuid();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color hex #rrggbb');
const channel = z.enum(['email', 'sms', 'push', 'inbox']);

const templateCreate = z
  .object({
    key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, 'key en minúsculas, números y guiones'),
    channel,
    locale: z.string().regex(/^[a-z]{2}(-[A-Za-z]{2})?$/, 'locale tipo es o es-PY'),
    subject: z.string().max(998).nullable().optional(),
    bodyHtml: z.string().max(200_000).nullable().optional(),
    bodyText: z.string().min(1).max(50_000),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.channel !== 'email' || !!v.subject, {
    message: 'email requiere subject',
    path: ['subject'],
  });

const templatePatch = z
  .object({
    subject: z.string().max(998).nullable().optional(),
    bodyHtml: z.string().max(200_000).nullable().optional(),
    bodyText: z.string().min(1).max(50_000).optional(),
    active: z.boolean().optional(),
  })
  .strict();

const previewSchema = z
  .object({
    channel: channel.default('email'),
    locale: z.string().min(2).max(10).optional(),
    brandId: z.string().min(1).max(64).optional(),
    data: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

/** Borrador de plantilla: se renderiza sin persistir. */
const draftPreviewSchema = z
  .object({
    channel: channel.default('email'),
    locale: z.string().min(2).max(10).optional(),
    brandId: z.string().min(1).max(64).optional(),
    subject: z.string().max(998).nullable().optional(),
    html: z.string().max(200_000).nullable().optional(),
    text: z.string().max(50_000).nullable().optional(),
    templateData: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .refine((v) => (v.channel === 'email' ? !!(v.html || v.text) : !!v.text), {
    message: 'el borrador requiere `text` (en email alcanza con `html`)',
    path: ['text'],
  })
  .refine((v) => v.channel !== 'email' || !!v.subject, {
    message: 'email requiere subject',
    path: ['subject'],
  });

const version = z.number().int().positive();

const layoutCreate = z
  .object({
    /** Sólo para reemplazar el layout existente de la marca (alternativa a `If-Match`). */
    version: version.optional(),
    brandId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    name: z.string().min(1).max(100),
    headerHtml: z.string().max(20_000).default(''),
    footerHtml: z.string().max(20_000).default(''),
    primaryColor: color.default('#2563eb'),
    backgroundColor: color.default('#f4f4f5'),
    textColor: color.default('#18181b'),
  })
  .strict();
const layoutPatch = layoutCreate.omit({ brandId: true }).partial();

type Headers_ = Record<string, string | string[] | undefined>;

const conflict = () =>
  new ConflictException('El layout fue modificado por otro usuario; recargue y reintente');

const guards = [SessionGuard, PermissionsGuard, CsrfGuard] as const;

@ApiTags('admin')
@Controller('admin/templates')
@UseGuards(...guards)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminTemplatesController {
  constructor(
    private readonly repo: ContentRepository,
    private readonly templates: TemplateService,
  ) {}

  @Get()
  @RequirePermissions('content:templates.read')
  @ApiOperation({ summary: 'Listar plantillas (todas las versiones)' })
  list(@Query('key') key?: string, @Query('channel') ch?: string) {
    const parsed = parseOrBadRequest(channel.optional(), ch);
    return this.repo.listTemplates({
      ...(key ? { key } : {}),
      ...(parsed ? { channel: parsed } : {}),
    });
  }

  @Get(':id')
  @RequirePermissions('content:templates.read')
  async get(@Param('id') id: string) {
    const found = await this.repo.findTemplate(parseOrBadRequest(uuid, id));
    if (!found) throw new NotFoundException('Plantilla no encontrada');
    return found;
  }

  @Post()
  @RequirePermissions('content:templates.write')
  @ApiOperation({ summary: 'Crear una plantilla (versión nueva si key+canal+locale ya existen)' })
  create(@Body() body: unknown) {
    return this.repo.createTemplate(parseOrBadRequest(templateCreate, body));
  }

  @Put(':id')
  @RequirePermissions('content:templates.write')
  async update(@Param('id') id: string, @Body() body: unknown) {
    const patch = parseOrBadRequest(templatePatch, body);
    const updated = await this.repo.updateTemplate(parseOrBadRequest(uuid, id), patch);
    if (!updated) throw new NotFoundException('Plantilla no encontrada');
    return updated;
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('content:templates.write')
  async remove(@Param('id') id: string): Promise<void> {
    if (!(await this.repo.deleteTemplate(parseOrBadRequest(uuid, id)))) {
      throw new NotFoundException('Plantilla no encontrada');
    }
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions('content:templates.read')
  @ApiOperation({
    summary: 'Previsualizar un borrador (sin persistir) con el mismo escape que el envío real',
  })
  async previewDraft(@Body() body: unknown) {
    const input = parseOrBadRequest(draftPreviewSchema, body);
    return this.templates.renderDraft({
      channel: input.channel,
      locale: input.locale,
      brandId: input.brandId,
      subject: input.subject,
      bodyHtml: input.html,
      bodyText: input.text,
      data: input.templateData,
    });
  }

  @Post(':key/preview')
  @HttpCode(200)
  @RequirePermissions('content:templates.read')
  @ApiOperation({ summary: 'Previsualizar una plantilla activa con datos de ejemplo' })
  async preview(@Param('key') key: string, @Body() body: unknown) {
    const input = parseOrBadRequest(previewSchema, body);
    return this.templates.render({ key, ...input });
  }
}

@ApiTags('admin')
@Controller('admin/layouts')
@UseGuards(...guards)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminLayoutsController {
  constructor(private readonly repo: ContentRepository) {}

  @Get()
  @RequirePermissions('content:templates.read')
  list() {
    return this.repo.listLayouts();
  }

  @Post()
  @RequirePermissions('content:templates.write')
  @ApiOperation({
    summary:
      'Crear el layout de una marca; si ya existe, reemplazarlo exige `If-Match` o `version` (428 sin ella, 409 si cambió)',
  })
  async create(@Body() body: unknown, @Headers() headers: Headers_) {
    const { version: bodyVersion, ...input } = parseOrBadRequest(layoutCreate, body);
    const existing = await this.repo.findLayoutByBrand(input.brandId);
    if (!existing) {
      const created = await this.repo.createLayout(input);
      if (!created) throw conflict(); // carrera: otro lo creó entre la lectura y el insert
      return created;
    }
    const updated = await this.repo.updateLayout(
      existing.id,
      input,
      expectedVersion(headers, bodyVersion),
    );
    if (updated === 'conflict' || updated === null) throw conflict();
    return updated;
  }

  @Put(':id')
  @RequirePermissions('content:templates.write')
  @ApiOperation({
    summary: 'Actualizar; exige `If-Match` o `version` (428 sin ella, 409 si el layout cambió)',
  })
  async update(@Param('id') id: string, @Body() body: unknown, @Headers() headers: Headers_) {
    const { version: bodyVersion, ...patch } = parseOrBadRequest(layoutPatch, body);
    const layoutId = parseOrBadRequest(uuid, id);
    const updated = await this.repo.updateLayout(
      layoutId,
      patch,
      expectedVersion(headers, bodyVersion),
    );
    if (updated === 'conflict') throw conflict();
    if (!updated) throw new NotFoundException('Layout no encontrado');
    return updated;
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('content:templates.write')
  async remove(@Param('id') id: string): Promise<void> {
    if (!(await this.repo.deleteLayout(parseOrBadRequest(uuid, id)))) {
      throw new NotFoundException('Layout no encontrado');
    }
  }
}

@ApiTags('admin')
@Controller('admin')
@UseGuards(...guards)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminMessagesController {
  constructor(private readonly messages: MessageService) {}

  @Get('messages')
  @RequirePermissions('content:messages.read')
  @ApiOperation({ summary: 'Ledger de mensajes (filtros y cursor)' })
  list(@Query() query: unknown) {
    return this.messages.list(parseOrBadRequest(messageQuerySchema, query));
  }

  @Get('messages/:id')
  @RequirePermissions('content:messages.read')
  @ApiOperation({ summary: 'Detalle; el contenido AUDIT sólo con content:messages.read-content' })
  detail(@CurrentSession() session: StoredSession, @Param('id') id: string) {
    return this.messages.detail(
      parseOrBadRequest(uuid, id),
      hasPermission(session.permissions, 'content:messages.read-content'),
    );
  }

  @Post('notifications/broadcast')
  @RequirePermissions('content:notifications.send')
  @ApiOperation({ summary: 'Broadcast manual por lista de usuarios o por permiso' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async broadcast(
    @CurrentSession() session: StoredSession,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ): Promise<BroadcastResult> {
    const input = parseOrBadRequest(broadcastSchema, body);
    const request = broadcastToRequest(input);
    // Con `Idempotency-Key` un reintento del cliente no duplica el broadcast; sin ella, cada envío es nuevo.
    const key = headers['idempotency-key'] ? idempotencyKeyFrom(headers) : `admin-${randomUUID()}`;
    const sent = await this.messages.send(request, key, {
      callerId: `admin:${session.userId}`,
      sourceService: 'admin',
      userReference: session.userId,
    });
    return { ...sent.result, recipients: await this.messages.recipientsOf(request, sent) };
  }
}
