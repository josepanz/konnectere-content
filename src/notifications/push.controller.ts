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
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CsrfGuard, CurrentSession, SessionGuard, type StoredSession } from '@konnectere/bff-kit';
import type { VapidPublicKey } from '@konnectere/contracts';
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

@ApiTags('push')
@Controller('push')
@UseGuards(SessionGuard, CsrfGuard)
@ApiCookieAuth('knx_sid')
export class PushController {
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
    const record = await this.repo.addPushSubscription({
      userId: session.userId,
      kind: input.kind,
      target,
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
    return { id: record.id, kind: record.kind };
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
