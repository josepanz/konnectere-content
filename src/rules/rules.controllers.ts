import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME } from '../common/swagger.js';
import { SkipThrottle } from '@nestjs/throttler';
import {
  CsrfGuard,
  CurrentService,
  CurrentSession,
  PermissionsGuard,
  RequirePermissions,
  ServiceAuthGuard,
  SessionGuard,
  type ServiceIdentity,
  type StoredSession,
} from '@konnectere/bff-kit';
import { z } from 'zod';
import { ifMatchVersion } from '../common/optimistic.js';
import { parseOrBadRequest } from '../common/zod.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { idempotencyKeyFrom } from '../messages/internal.controller.js';
import { ContentRepository } from '../repository/content.repository.js';
import { EmissionService } from './emission.service.js';
import { EventDeclarationService } from './event-declaration.service.js';
import {
  definitionsSchema,
  emissionsQuerySchema,
  emitSchema,
  knownUsersQuerySchema,
  previewSchema,
  restoreDefaultsSchema,
  ruleSchemas,
  rulesQuerySchema,
  sampleSchema,
  toggleSchema,
} from './rule.dto.js';
import { RuleSeeder } from './rule-seeder.service.js';
import { RuleService } from './rule.service.js';

type Headers_ = Record<string, string | string[] | undefined>;
const uuid = z.uuid();

@ApiTags('admin')
@Controller('admin/rules')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminRulesController {
  private readonly schemas;
  private readonly preview;

  constructor(
    private readonly rules: RuleService,
    private readonly seeder: RuleSeeder,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    const limits = {
      specsMax: config.messaging.rules.recipientSpecsMax,
      selectorsMax: config.messaging.csv.maxRows,
    };
    this.schemas = ruleSchemas(limits);
    this.preview = previewSchema(limits);
  }

  @Get()
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Reglas de notificación (filtros: eventKey, source, active)' })
  list(@Query() query: unknown) {
    return this.rules.list(parseOrBadRequest(rulesQuerySchema, query));
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions('content:rules.write')
  @ApiOperation({ summary: 'Crear una regla' })
  create(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    return this.rules.create(parseOrBadRequest(this.schemas.create, body), session.userId);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Vista previa de una regla (guardada o borrador) sin enviar nada' })
  previewRule(@Body() body: unknown) {
    return this.rules.preview(parseOrBadRequest(this.preview, body));
  }

  @Post('defaults/restore')
  @HttpCode(200)
  @RequirePermissions('content:rules.write')
  @ApiOperation({
    summary:
      'Restaurar las reglas por defecto que faltan (borradas o sin sembrar), de un evento o de todos',
  })
  async restoreDefaults(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    const { eventKey } = parseOrBadRequest(restoreDefaultsSchema, body ?? {});
    if (eventKey && !this.seeder.hasDefaults(eventKey)) {
      throw new NotFoundException('El evento no tiene reglas por defecto');
    }
    return this.seeder.restore(session.userId, eventKey);
  }

  @Get(':id')
  @RequirePermissions('content:rules.read')
  get(@Param('id') id: string) {
    return this.rules.get(parseOrBadRequest(uuid, id));
  }

  @Patch(':id')
  @RequirePermissions('content:rules.write')
  @ApiOperation({
    summary: 'Editar parcialmente; `If-Match`/`version` es opcional (si viene, se verifica)',
  })
  update(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    const input = parseOrBadRequest(this.schemas.patch, body);
    const header = ifMatchVersion(headers);
    if (header !== undefined && input.version !== undefined && header !== input.version) {
      throw new BadRequestException('If-Match y version del cuerpo no coinciden');
    }
    return this.rules.update(
      parseOrBadRequest(uuid, id),
      input,
      header ?? input.version,
      session.userId,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('content:rules.write')
  async remove(@Param('id') id: string): Promise<void> {
    await this.rules.remove(parseOrBadRequest(uuid, id));
  }

  @Post(':id/duplicate')
  @HttpCode(201)
  @RequirePermissions('content:rules.write')
  @ApiOperation({ summary: 'Duplicar (la copia queda inactiva)' })
  duplicate(@CurrentSession() session: StoredSession, @Param('id') id: string) {
    return this.rules.duplicate(parseOrBadRequest(uuid, id), session.userId);
  }

  @Post(':id/toggle')
  @HttpCode(200)
  @RequirePermissions('content:rules.write')
  @ApiOperation({ summary: 'Activar/desactivar; sin `active` en el cuerpo alterna' })
  toggle(@CurrentSession() session: StoredSession, @Param('id') id: string, @Body() body: unknown) {
    const { active } = parseOrBadRequest(toggleSchema, body ?? {});
    return this.rules.toggle(parseOrBadRequest(uuid, id), active, session.userId);
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermissions('content:rules.write')
  @ApiOperation({ summary: 'Enviar la regla SÓLO al operador actual (inbox, marcada [TEST])' })
  test(@CurrentSession() session: StoredSession, @Param('id') id: string, @Body() body: unknown) {
    return this.rules.test(
      parseOrBadRequest(uuid, id),
      parseOrBadRequest(sampleSchema, body ?? {}),
      session.userId,
    );
  }
}

@ApiTags('admin')
@Controller('admin/emissions')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminEmissionsController {
  constructor(private readonly emissions: EmissionService) {}

  @Get()
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Ledger de ejecuciones de eventos (paginado por cursor)' })
  list(@Query() query: unknown) {
    return this.emissions.list(parseOrBadRequest(emissionsQuerySchema, query));
  }

  @Get(':id')
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Detalle: reglas evaluadas, destinatarios por bloque y entregas' })
  get(@Param('id') id: string) {
    return this.emissions.get(parseOrBadRequest(uuid, id));
  }
}

@ApiTags('admin')
@Controller('admin')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminDirectoryController {
  constructor(private readonly repo: ContentRepository) {}

  @Get('known-users')
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Buscar usuarios conocidos por id o nombre (selector de personas)' })
  async knownUsers(@Query() query: unknown) {
    const { q, limit } = parseOrBadRequest(knownUsersQuerySchema, query);
    const rows = await this.repo.searchKnownUsers(q, limit);
    return {
      items: rows.map((r) => ({
        userId: r.userId,
        username: r.username,
        tenantId: r.tenantId,
        groupId: r.groupId,
        unitId: r.unitId,
        lastSeenAt: r.lastSeenAt.toISOString(),
      })),
    };
  }

  @Get('permissions/known')
  @RequirePermissions('content:rules.read')
  @ApiOperation({ summary: 'Permisos vistos en las sesiones (autocompletar)' })
  async knownPermissions() {
    return { items: await this.repo.listKnownPermissions() };
  }
}

/** API M2M del motor: emitir eventos y declarar el catálogo del productor. */
@ApiTags('internal')
@Controller('internal/events')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalEventsController {
  constructor(
    private readonly emissions: EmissionService,
    private readonly declarations: EventDeclarationService,
  ) {}

  @Post('emit')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Emitir un evento con contexto: las reglas deciden a quién, cómo y qué',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  emit(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
  ) {
    const request = headers['x-request-id'];
    return this.emissions.emit(
      parseOrBadRequest(emitSchema, body),
      idempotencyKeyFrom(headers),
      service,
      { requestId: (Array.isArray(request) ? request[0] : request)?.slice(0, 128) },
    );
  }

  @Put('definitions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Declarar (upsert por lote) los eventos del productor' })
  declare(@CurrentService() service: ServiceIdentity, @Body() body: unknown) {
    return this.declarations.declare(service.id, parseOrBadRequest(definitionsSchema, body));
  }
}
