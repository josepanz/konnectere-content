import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SESSION_SECURITY_SCHEME } from '../common/swagger.js';
import {
  AllowAnySession,
  CsrfGuard,
  CurrentSession,
  SessionGuard,
  type StoredSession,
} from '@konnectere/bff-kit';
import type { VapidPublicKey } from '@konnectere/contracts';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { parseOrBadRequest } from '../common/zod.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';

/**
 * Anti-SSRF: el servidor hace POST al endpoint de la suscripción, así que debe ser https y un host DNS
 * público (sin IP literal, `localhost` ni sufijos internos).
 */
export function isSafePushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) return false;
  if (host === 'localhost' || !host.includes('.')) return false;
  return !/\.(local|internal|localhost|lan|home|corp)$/.test(host);
}

const subscriptionSchema = z
  .object({
    kind: z.enum(['webpush', 'fcm']),
    /** Identificador de dispositivo del cliente (agrupa sus suscripciones para desuscribirlas juntas). */
    deviceId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional(),
    token: z.string().min(10).max(4096).optional(),
    subscription: z
      .object({
        endpoint: z.string().max(2048),
        expirationTime: z.number().nullable().optional(),
        keys: z.record(z.string(), z.string().max(512)).optional(),
      })
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === 'fcm' && !value.token) {
      ctx.addIssue({ code: 'custom', path: ['token'], message: 'fcm requiere `token`' });
    }
    if (value.kind === 'webpush') {
      if (!value.subscription) {
        ctx.addIssue({
          code: 'custom',
          path: ['subscription'],
          message: 'webpush requiere `subscription`',
        });
      } else if (!isSafePushEndpoint(value.subscription.endpoint)) {
        ctx.addIssue({
          code: 'custom',
          path: ['subscription', 'endpoint'],
          message: 'endpoint inválido (https público)',
        });
      }
    }
  });

const unsubscribeSchema = z
  .object({
    scope: z.enum(['session', 'device', 'all']),
    deviceId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional(),
    /** Endpoint (webpush) o token (fcm) del dispositivo actual. */
    target: z.string().min(10).max(4096).optional(),
  })
  .strict()
  .refine((v) => v.scope !== 'device' || !!(v.deviceId ?? v.target), {
    message: 'scope=device requiere `deviceId` o `target`',
    path: ['deviceId'],
  });

/** Hash del id de sesión: la suscripción queda atada a la sesión sin guardar el `sid`. */
export const sessionHash = (sid: string): string =>
  createHash('sha256').update(`push-session:${sid}`).digest('hex');

@ApiTags('push')
@Controller('push')
@UseGuards(SessionGuard, CsrfGuard)
// Solo la sesión: cada usuario opera sobre sus propias notificaciones (explícito desde bff-kit 2).
@AllowAnySession()
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
export class PushController {
  private readonly logger = new Logger(PushController.name);

  constructor(
    private readonly repo: ContentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('vapid-public-key')
  @ApiOperation({ summary: 'Clave pública VAPID (null si Web Push no está configurado)' })
  vapidKey(): VapidPublicKey {
    return { key: this.config.push.vapid.publicKey ?? null };
  }

  @Post('subscriptions')
  @ApiOperation({ summary: 'Registrar una suscripción push (webpush o fcm)' })
  async subscribe(@CurrentSession() session: StoredSession, @Body() body: unknown) {
    const input = parseOrBadRequest(subscriptionSchema, body);
    const target =
      input.kind === 'fcm' ? (input.token as string) : (input.subscription?.endpoint as string);
    const { record, invalidated } = await this.repo.addPushSubscription({
      userId: session.userId,
      kind: input.kind,
      target,
      sessionHash: sessionHash(session.sid),
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
      subscription:
        input.kind === 'webpush' && input.subscription
          ? {
              endpoint: input.subscription.endpoint,
              ...(input.subscription.expirationTime !== undefined
                ? { expirationTime: input.subscription.expirationTime }
                : {}),
              ...(input.subscription.keys ? { keys: input.subscription.keys } : {}),
            }
          : null,
    });
    if (invalidated > 0) {
      // El dispositivo cambió de dueño (p. ej. otro usuario inició sesión): la suscripción anterior se invalidó.
      this.logger.warn(`suscripción push reasignada: ${invalidated} anterior(es) invalidada(s)`);
    }
    return { id: record.id, kind: record.kind, replaced: invalidated };
  }

  @Post('subscriptions/unsubscribe')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Desuscribir push de la sesión actual, de un dispositivo (deviceId o target) o todas las del usuario (logout)',
  })
  async unsubscribeMany(
    @CurrentSession() session: StoredSession,
    @Body() body: unknown,
  ): Promise<{ removed: number }> {
    const input = parseOrBadRequest(unsubscribeSchema, body);
    if (input.scope === 'all') {
      return { removed: await this.repo.removeAllPushSubscriptions(session.userId) };
    }
    const filter =
      input.scope === 'session'
        ? { sessionHash: sessionHash(session.sid) }
        : {
            ...(input.deviceId ? { deviceId: input.deviceId } : {}),
            ...(input.target ? { target: input.target } : {}),
          };
    return { removed: await this.repo.removePushSubscriptionsWhere(session.userId, filter) };
  }

  @Delete('subscriptions/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Eliminar una suscripción propia' })
  async unsubscribe(
    @CurrentSession() session: StoredSession,
    @Param('id') id: string,
  ): Promise<void> {
    if (
      !(await this.repo.removePushSubscription(session.userId, parseOrBadRequest(z.uuid(), id)))
    ) {
      throw new NotFoundException('Suscripción no encontrada');
    }
  }
}
