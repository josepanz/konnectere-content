import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
  PayloadTooLargeException,
  UseGuards,
  Inject,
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
import type { Request } from 'express';
import { z } from 'zod';
import { expectedVersion, ifMatchVersion } from '../common/optimistic.js';
import { parseOrBadRequest } from '../common/zod.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ImageService } from '../storage/image.service.js';
import { broadcastSchemas, type BroadcastSchemas } from './broadcast.dto.js';
import { BroadcastService } from './broadcast.service.js';
import { CsvFormatError, CsvLimitError, validateCsv } from './csv.js';

type Headers_ = Record<string, string | string[] | undefined>;
const uuid = z.uuid();

/** Escritura: el permiso nuevo o el histórico de envío manual. */
const WRITE = ['content:broadcasts.write', 'content:notifications.send'] as const;

@ApiTags('admin')
@Controller('admin')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminBroadcastsController {
  private readonly schemas: BroadcastSchemas;

  constructor(
    private readonly broadcasts: BroadcastService,
    private readonly images: ImageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.schemas = broadcastSchemas(config);
  }

  @Get('broadcasts')
  @RequirePermissions('content:broadcasts.read')
  @ApiOperation({ summary: 'Listar broadcasts (filtros: status, active, q, deleted, from, to)' })
  list(@Query() query: unknown) {
    return this.broadcasts.list(parseOrBadRequest(this.schemas.list, query));
  }

  @Get('broadcasts/:id')
  @RequirePermissions('content:broadcasts.read')
  @ApiOperation({
    summary: 'Detalle con métricas agregadas (entregadas/leídas), nunca las notificaciones',
  })
  get(@Param('id') id: string) {
    return this.broadcasts.get(parseOrBadRequest(uuid, id));
  }

  @Post('broadcasts')
  @RequirePermissions(...WRITE)
  @ApiOperation({
    summary:
      'Crear. `createdBy` sale de la sesión. Sin publishAt se envía ya; con publishAt futuro queda programado',
  })
  create(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    return this.broadcasts.create(parseOrBadRequest(this.schemas.create, body), session.userId);
  }

  @Put('broadcasts/:id')
  @RequirePermissions(...WRITE)
  @ApiOperation({ summary: 'Editar; exige `If-Match` o `version` (428 sin ella, 409 si cambió)' })
  update(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    const input = parseOrBadRequest(this.schemas.patch, body);
    return this.broadcasts.update(
      parseOrBadRequest(uuid, id),
      input,
      expectedVersion(headers, input.version),
      session.userId,
    );
  }

  @Post('broadcasts/:id/activate')
  @HttpCode(200)
  @RequirePermissions(...WRITE)
  @ApiOperation({ summary: 'Activar; exige `If-Match` o `version`' })
  activate(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    return this.toggle({ session, id, body, headers, active: true });
  }

  @Post('broadcasts/:id/deactivate')
  @HttpCode(200)
  @RequirePermissions(...WRITE)
  @ApiOperation({ summary: 'Desactivar (se oculta de los inbox); exige `If-Match` o `version`' })
  deactivate(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    return this.toggle({ session, id, body, headers, active: false });
  }

  private toggle(args: {
    session: StoredSession;
    id: string;
    body: unknown;
    headers: Headers_;
    active: boolean;
  }) {
    const input = parseOrBadRequest(this.schemas.toggle, args.body ?? {});
    return this.broadcasts.setActive(
      parseOrBadRequest(uuid, args.id),
      args.active,
      expectedVersion(args.headers, input.version),
      args.session.userId,
    );
  }

  @Delete('broadcasts/:id')
  @HttpCode(204)
  @RequirePermissions(...WRITE)
  @ApiOperation({ summary: 'Baja lógica (opcional `If-Match`)' })
  async remove(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Headers() headers: Headers_,
  ): Promise<void> {
    await this.broadcasts.remove(
      parseOrBadRequest(uuid, id),
      ifMatchVersion(headers),
      session.userId,
    );
  }

  @Post('broadcasts/recipients/preview')
  @HttpCode(200)
  @RequirePermissions(...WRITE)
  @ApiOperation({ summary: 'Cantidad de usuarios que alcanzaría un destino (sin enviar nada)' })
  preview(@Body() body: unknown) {
    const input = parseOrBadRequest(this.schemas.preview, body);
    return this.broadcasts.previewRecipients(input.target, input.permission);
  }

  @Post('broadcasts/recipients/csv')
  @HttpCode(200)
  @RequirePermissions(...WRITE, 'content:announcements.write')
  @ApiOperation({
    summary:
      'Validar un CSV de destinatarios (Content-Type text/csv). Devuelve selectores válidos y el reporte de filas inválidas',
  })
  csv(@Query() query: unknown, @Req() req: Request) {
    const { type } = parseOrBadRequest(this.schemas.csvQuery, query);
    const text: unknown = req.body;
    if (typeof text !== 'string' || text.trim() === '') {
      throw new UnprocessableEntityException(
        'Enviar el CSV como cuerpo con Content-Type: text/csv',
      );
    }
    try {
      return validateCsv(
        text,
        type,
        this.config.messaging.csv.columns,
        this.config.messaging.csv.maxRows,
      );
    } catch (error) {
      if (error instanceof CsvLimitError) throw new PayloadTooLargeException(error.message);
      if (error instanceof CsvFormatError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }

  @Post('images/upload-url')
  @HttpCode(200)
  @RequirePermissions(...WRITE, 'content:announcements.write')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({
    summary:
      'URL prefirmada de subida de imagen (valida tipo y tamaño); luego se referencia con `imageKey`',
  })
  uploadUrl(@Body() body: unknown) {
    const input = parseOrBadRequest(this.schemas.uploadUrl, body);
    return this.images.createUpload(input.contentType, input.size);
  }
}
