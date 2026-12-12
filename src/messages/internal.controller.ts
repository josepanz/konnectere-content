import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentService, ServiceAuthGuard, type ServiceIdentity } from '@konnectere/bff-kit';
import type { Response } from 'express';
import { parseOrBadRequest } from '../common/zod.js';
import {
  broadcastSchema,
  type BroadcastResult,
  broadcastToRequest,
  IDEMPOTENCY_KEY,
  type MessageResult,
  sendMessageSchema,
} from './message.dto.js';
import { type CallerContext, MessageService } from './message.service.js';

type Headers_ = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** Contexto de trazabilidad: `X-Source-Service`, `X-User-Reference`, `X-Request-Id`. */
export function callerFrom(service: ServiceIdentity, headers: Headers_): CallerContext {
  const source = first(headers['x-source-service']);
  const userReference = first(headers['x-user-reference']);
  if (
    userReference !== undefined &&
    (userReference.length > 128 || /\p{Cc}/u.test(userReference))
  ) {
    throw new BadRequestException('X-User-Reference inválido');
  }
  const requestId = first(headers['x-request-id']);
  return {
    callerId: service.id,
    sourceService: source && /^[A-Za-z0-9._-]{1,64}$/.test(source) ? source : service.id,
    ...(userReference ? { userReference } : {}),
    ...(requestId ? { requestId: requestId.slice(0, 128) } : {}),
  };
}

export function idempotencyKeyFrom(headers: Headers_): string {
  const key = first(headers['idempotency-key']);
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    throw new BadRequestException(
      'Idempotency-Key requerida (8-128 caracteres: letras, números, . _ : -)',
    );
  }
  return key;
}

@ApiTags('internal')
@Controller('internal')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalController {
  constructor(private readonly messages: MessageService) {}

  @Post('messages')
  @HttpCode(201)
  @ApiOperation({ summary: 'Enviar un mensaje (email, sms, push o inbox) con idempotencia' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Source-Service', required: false })
  @ApiHeader({ name: 'X-User-Reference', required: false })
  async send(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MessageResult> {
    const request = parseOrBadRequest(sendMessageSchema, body);
    const { result, created } = await this.messages.send(
      request,
      idempotencyKeyFrom(headers),
      callerFrom(service, headers),
    );
    res.status(created ? 201 : 200);
    return result;
  }

  @Post('notifications/broadcast')
  @HttpCode(201)
  @ApiOperation({ summary: 'Notificación a una lista de usuarios o a quienes tengan un permiso' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async broadcast(
    @CurrentService() service: ServiceIdentity,
    @Headers() headers: Headers_,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BroadcastResult> {
    const input = parseOrBadRequest(broadcastSchema, body);
    const request = broadcastToRequest(input);
    const { result, created } = await this.messages.send(
      request,
      idempotencyKeyFrom(headers),
      callerFrom(service, headers),
    );
    res.status(created ? 201 : 200);
    return { ...result, recipients: (await this.messages.resolveUsers(request)).length };
  }
}
