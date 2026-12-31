import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME } from '../common/swagger.js';
import {
  AllowAnySession,
  CsrfGuard,
  CurrentSession,
  SessionGuard,
  type StoredSession,
} from '@konnectere/bff-kit';
import {
  NOTIFICATION_HEARTBEAT_MS,
  NOTIFICATION_STREAM_EVENTS,
  type UnreadCount,
} from '@konnectere/contracts';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { parseOrBadRequest } from '../common/zod.js';
import { type NotificationPageDto, NotificationService } from './notification.service.js';
import { PresenceService } from './presence.service.js';
import { StreamHub } from './stream.hub.js';

const listQuery = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  unread: z.stringbool().optional(),
});
const idParam = z.uuid();

@ApiTags('notifications')
@Controller('notifications/me')
@UseGuards(SessionGuard, CsrfGuard)
// Solo la sesión: cada usuario opera sobre sus propias notificaciones (explícito desde bff-kit 2).
@AllowAnySession()
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class MeNotificationsController {
  constructor(
    private readonly notifications: NotificationService,
    private readonly hub: StreamHub,
    private readonly presence: PresenceService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Mis notificaciones (cursor, limit, unread=true)' })
  async list(
    @CurrentSession() session: StoredSession,
    @Query() query: unknown,
  ): Promise<NotificationPageDto> {
    await this.presence.touch(session);
    return this.notifications.list(session.userId, parseOrBadRequest(listQuery, query));
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Cantidad de notificaciones sin leer' })
  async unreadCount(@CurrentSession() session: StoredSession): Promise<UnreadCount> {
    return { count: await this.notifications.unreadCount(session.userId) };
  }

  /** SSE: `notification.created`, `notification.read`, `unread-count`; heartbeat (comentario) cada 25 s. */
  @Get('stream')
  @SkipThrottle()
  @ApiOperation({ summary: 'Stream SSE de eventos de notificaciones' })
  async stream(
    @CurrentSession() session: StoredSession,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (this.hub.isFull(session.userId)) {
      throw new HttpException(
        'Demasiadas conexiones de stream abiertas',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.presence.touch(session);
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // nginx/ingress: sin buffering para que los eventos salgan al instante
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.write('retry: 5000\n\n');

    const unlisten = this.hub.listen(session.userId, (envelope) =>
      send(envelope.event, envelope.data),
    );
    const heartbeat = setInterval(() => res.write(': ping\n\n'), NOTIFICATION_HEARTBEAT_MS);
    // La sesión vence: se cierra el stream para que el cliente re-autentique.
    const ttl = Math.min(Math.max(session.expiresAt - Date.now(), 0), 2_147_000_000);
    const expiry = setTimeout(() => res.end(), ttl);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(expiry);
      unlisten();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);

    send(NOTIFICATION_STREAM_EVENTS.unreadCount, {
      count: await this.notifications.unreadCount(session.userId),
    });
  }

  @Post('read-all')
  @HttpCode(204)
  @ApiOperation({ summary: 'Marcar todas como leídas' })
  async readAll(@CurrentSession() session: StoredSession): Promise<void> {
    await this.notifications.markAllRead(session.userId);
  }

  @Post(':id/read')
  @HttpCode(204)
  @ApiOperation({ summary: 'Marcar una notificación como leída' })
  async read(@CurrentSession() session: StoredSession, @Param('id') id: string): Promise<void> {
    await this.notifications.markRead(session.userId, parseOrBadRequest(idParam, id));
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Eliminar una notificación' })
  async remove(@CurrentSession() session: StoredSession, @Param('id') id: string): Promise<void> {
    await this.notifications.remove(session.userId, parseOrBadRequest(idParam, id));
  }
}
