import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME } from '../common/swagger.js';
import {
  AllowAnySession,
  CsrfGuard,
  CurrentSession,
  PermissionsGuard,
  RequirePermissions,
  SessionGuard,
  type StoredSession,
} from '@konnectere/bff-kit';
import { z } from 'zod';
import { expectedVersion, ifMatchVersion } from '../common/optimistic.js';
import { parseOrBadRequest } from '../common/zod.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PresenceService } from '../notifications/presence.service.js';
import { announcementSchemas, type AnnouncementSchemas } from './announcement.dto.js';
import { AnnouncementService } from './announcement.service.js';

type Headers_ = Record<string, string | string[] | undefined>;
const uuid = z.uuid();

@ApiTags('admin')
@Controller('admin/announcements')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminAnnouncementsController {
  private readonly schemas: AnnouncementSchemas;

  constructor(
    private readonly announcements: AnnouncementService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.schemas = announcementSchemas(config);
  }

  @Get()
  @RequirePermissions('content:announcements.read')
  @ApiOperation({ summary: 'Listar anuncios al login' })
  list(@Query() query: unknown) {
    return this.announcements.list(parseOrBadRequest(this.schemas.list, query));
  }

  @Get(':id')
  @RequirePermissions('content:announcements.read')
  get(@Param('id') id: string) {
    return this.announcements.get(parseOrBadRequest(uuid, id));
  }

  @Post()
  @RequirePermissions('content:announcements.write')
  @ApiOperation({
    summary: 'Crear anuncio (prioridad y tope diario 1..ANNOUNCEMENT_MAX_DAILY_CAP)',
  })
  create(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    return this.announcements.create(parseOrBadRequest(this.schemas.create, body), session.userId);
  }

  @Put(':id')
  @RequirePermissions('content:announcements.write')
  @ApiOperation({ summary: 'Editar; exige `If-Match` o `version`' })
  update(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    const input = parseOrBadRequest(this.schemas.patch, body);
    return this.announcements.update(
      parseOrBadRequest(uuid, id),
      input,
      expectedVersion(headers, input.version),
      session.userId,
    );
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions('content:announcements.write')
  activate(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    return this.toggle({ session, id, body, headers, active: true });
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermissions('content:announcements.write')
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
    return this.announcements.setActive(
      parseOrBadRequest(uuid, args.id),
      args.active,
      expectedVersion(args.headers, input.version),
      args.session.userId,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('content:announcements.write')
  async remove(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Headers() headers: Headers_,
  ): Promise<void> {
    await this.announcements.remove(
      parseOrBadRequest(uuid, id),
      ifMatchVersion(headers),
      session.userId,
    );
  }
}

/** Anuncios al login del usuario final: pendientes de mostrar y registro de "mostrado". */
@ApiTags('notifications')
@Controller('notifications/me/announcements')
@UseGuards(SessionGuard, CsrfGuard)
// Solo la sesión: cada usuario opera sobre sus propias notificaciones (explícito desde bff-kit 2).
@AllowAnySession()
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class MeAnnouncementsController {
  constructor(
    private readonly announcements: AnnouncementService,
    private readonly presence: PresenceService,
  ) {}

  @Get('pending')
  @ApiOperation({
    summary: 'Anuncios vigentes que aún no alcanzaron su tope diario (por prioridad)',
  })
  async pending(@CurrentSession() session: StoredSession) {
    await this.presence.touch(session);
    return { items: await this.announcements.pending(session.userId, session.permissions) };
  }

  @Post(':id/shown')
  @HttpCode(200)
  @ApiOperation({ summary: 'Registrar que se mostró (suma al contador del día; no pasa del tope)' })
  shown(@CurrentSession() session: StoredSession, @Param('id') id: string) {
    return this.announcements.markShown(
      session.userId,
      session.permissions,
      parseOrBadRequest(uuid, id),
    );
  }
}
