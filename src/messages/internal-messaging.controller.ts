import { Body, Controller, Headers, HttpCode, Post, Put, Res, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentService, ServiceAuthGuard, type ServiceIdentity } from '@konnectere/bff-kit';
import type { Response } from 'express';
import { parseOrBadRequest } from '../common/zod.js';
import { DeviceService } from '../devices/device.service.js';
import {
  attributesSchema,
  deviceSeenSchema,
  notifyEventSchema,
  smsStatusWebhook,
  topicMembersSchema,
  topicSendSchema,
} from '../events/event.dto.js';
import { EventService } from '../events/event.service.js';
import { SmsStatusService } from '../jobs/sms-status.service.js';
import { PushTopicService } from '../push/topic.service.js';
import { ContentRepository } from '../repository/content.repository.js';
import { callerFrom, idempotencyKeyFrom } from './internal.controller.js';

type Headers_ = Record<string, string | string[] | undefined>;

/** API M2M de mensajería avanzada: eventos, dispositivos, atributos jerárquicos, tópicos FCM y webhook SMS. */
@ApiTags('internal')
@Controller('internal')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalMessagingController {
  constructor(
    private readonly events: EventService,
    private readonly devices: DeviceService,
    private readonly topics: PushTopicService,
    private readonly sms: SmsStatusService,
    private readonly repo: ContentRepository,
  ) {}

  @Post('notify-user/event')
  @ApiOperation({ summary: 'Disparar un evento del catálogo a un usuario (idempotente por canal)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async notifyEvent(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.events.notifyUser(
      parseOrBadRequest(notifyEventSchema, body),
      idempotencyKeyFrom(headers),
      callerFrom(service, headers),
    );
    const created = result.channels.some((c) => c.status === 'sent' && c.replayed === false);
    res.status(created ? 201 : 200);
    return result;
  }

  @Post('security/device-seen')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Registrar el dispositivo de un login; si es nuevo dispara `security.new-device`',
  })
  deviceSeen(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
  ) {
    return this.devices.seen(
      parseOrBadRequest(deviceSeenSchema, body),
      callerFrom(service, headers),
    );
  }

  @Put('users/attributes')
  @ApiOperation({
    summary:
      'Informar atributos jerárquicos (tenant/grupo/unidad) de usuarios: alimenta el adaptador `claims`',
  })
  async attributes(@Body() body: unknown) {
    const { users } = parseOrBadRequest(attributesSchema, body);
    return { updated: await this.repo.setUserAttributes(users) };
  }

  @Post('push/topics/send')
  @ApiOperation({ summary: 'Enviar push a un tópico FCM (idempotente)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async topicSend(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { result, created } = await this.topics.send(
      parseOrBadRequest(topicSendSchema, body),
      idempotencyKeyFrom(headers),
      callerFrom(service, headers),
    );
    res.status(created ? 201 : 200);
    return result;
  }

  @Post('push/topics/subscribe')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suscribir los tokens FCM de usuarios a un tópico' })
  subscribe(@Body() body: unknown) {
    const { topic, userIds } = parseOrBadRequest(topicMembersSchema, body);
    return this.topics.subscribe(topic, userIds);
  }

  @Post('push/topics/unsubscribe')
  @HttpCode(200)
  @ApiOperation({ summary: 'Quitar los tokens FCM de usuarios de un tópico' })
  unsubscribe(@Body() body: unknown) {
    const { topic, userIds } = parseOrBadRequest(topicMembersSchema, body);
    return this.topics.unsubscribe(topic, userIds);
  }

  @Post('webhooks/sms-status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Estado de entrega de un SMS informado por el proveedor (webhook)' })
  smsStatus(@Body() body: unknown) {
    const { providerMessageId, status } = parseOrBadRequest(smsStatusWebhook, body);
    return this.sms.webhook(providerMessageId, status);
  }
}
