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
import { expectedVersion } from '../common/optimistic.js';
import { parseOrBadRequest } from '../common/zod.js';
import { eventCreate, eventPatch, preferencesSchema } from './event.dto.js';
import { EventService } from './event.service.js';
import { PreferencesService } from './preferences.service.js';

type Headers_ = Record<string, string | string[] | undefined>;
const uuid = z.uuid();

@ApiTags('admin')
@Controller('admin/events')
@UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class AdminEventsController {
  constructor(private readonly events: EventService) {}

  @Get()
  @RequirePermissions('content:events.read')
  @ApiOperation({ summary: 'Catálogo de eventos de sistema' })
  list() {
    return this.events.list();
  }

  @Get(':id')
  @RequirePermissions('content:events.read')
  get(@Param('id') id: string) {
    return this.events.get(parseOrBadRequest(uuid, id));
  }

  @Post()
  @RequirePermissions('content:events.write')
  @ApiOperation({
    summary: 'Registrar un evento (clave, canales por defecto, plantilla por canal)',
  })
  create(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    return this.events.create(parseOrBadRequest(eventCreate, body), session.userId);
  }

  @Put(':id')
  @RequirePermissions('content:events.write')
  @ApiOperation({ summary: 'Editar; exige `If-Match` o `version`' })
  update(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers() headers: Headers_,
  ) {
    const { version, ...patch } = parseOrBadRequest(eventPatch, body);
    return this.events.update(
      parseOrBadRequest(uuid, id),
      patch,
      expectedVersion(headers, version),
      session.userId,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('content:events.write')
  @ApiOperation({ summary: 'Borrar (los eventos de sistema no se pueden borrar)' })
  async remove(@Param('id') id: string): Promise<void> {
    await this.events.remove(parseOrBadRequest(uuid, id));
  }
}

/** Preferencias de canal del propio usuario. */
@ApiTags('notifications')
@Controller('notifications/me/preferences')
@UseGuards(SessionGuard, CsrfGuard)
// Solo la sesión: cada usuario opera sobre sus propias notificaciones (explícito desde bff-kit 2).
@AllowAnySession()
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class MePreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Get()
  @ApiOperation({
    summary: 'Eventos y canales con mi preferencia (los obligatorios vienen bloqueados)',
  })
  get(@CurrentSession() session: StoredSession) {
    return this.preferences.get(session.userId);
  }

  @Put()
  @ApiOperation({
    summary: 'Actualizar preferencias; desactivar un evento obligatorio devuelve 422',
  })
  set(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    const { preferences } = parseOrBadRequest(preferencesSchema, body);
    return this.preferences.set(session.userId, preferences);
  }
}
