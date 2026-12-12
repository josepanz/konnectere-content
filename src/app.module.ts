import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  ProblemDetailsFilter,
  RequestIdMiddleware,
  SessionModule,
  type RedisLike,
} from '@konnectere/bff-kit';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { LoggerModule } from 'nestjs-pino';
import {
  AdminLayoutsController,
  AdminMessagesController,
  AdminTemplatesController,
} from './admin/admin.controllers.js';
import { defaultCatalog } from './channels/catalog.js';
import { ChannelRegistry } from './channels/registry.js';
import { PROVIDER_CATALOG, type ProviderCatalog } from './channels/types.js';
import { APP_CONFIG, type AppConfig, loadConfig } from './config/app-config.js';
import { HealthController } from './health/health.controller.js';
import { InternalController } from './messages/internal.controller.js';
import { MessageService } from './messages/message.service.js';
import { MeNotificationsController } from './notifications/me.controller.js';
import { NotificationService } from './notifications/notification.service.js';
import { PresenceService } from './notifications/presence.service.js';
import { PushController } from './notifications/push.controller.js';
import {
  LocalPubSub,
  PUBSUB,
  type PubSub,
  RedisPubSub,
  StreamHub,
} from './notifications/stream.hub.js';
import { PurgeService } from './purge/purge.service.js';
import { ContentRepository } from './repository/content.repository.js';
import { PrismaContentRepository } from './repository/prisma-content.repository.js';
import { TemplateService } from './templates/template.service.js';

export interface AppModuleOptions {
  env?: Record<string, string | undefined>;
  /** Cliente Redis de sesión ya creado (tests); si falta se crea desde `REDIS_URL`. */
  redis?: RedisLike;
  /** Repositorio alternativo (tests); por defecto Prisma. */
  repository?: ContentRepository;
  /** Catálogo de providers alternativo (tests). */
  catalog?: ProviderCatalog;
  /** Pub/sub alternativo (tests); por defecto Redis si hay `REDIS_URL`, si no local. */
  pubsub?: PubSub;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const config: AppConfig = loadConfig(options.env ?? process.env);
    const session = config.session;
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.logLevel,
            // Nunca loguear cookies, claves ni contenido de mensajes.
            redact: {
              paths: [
                'req.headers.cookie',
                'req.headers.authorization',
                'req.headers["x-api-key"]',
                'req.headers["x-csrf-token"]',
                'res.headers["set-cookie"]',
                '*.password',
                '*.token',
                '*.apiKey',
                '*.body',
                '*.html',
                '*.text',
              ],
              censor: '[redacted]',
            },
            genReqId: (req: IncomingMessage) => {
              const incoming = req.headers['x-request-id'];
              const value = Array.isArray(incoming) ? incoming[0] : incoming;
              const id = value && REQUEST_ID.test(value) ? value : randomUUID();
              req.headers['x-request-id'] = id;
              return id;
            },
            customProps: (req: IncomingMessage) => ({ requestId: req.headers['x-request-id'] }),
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: req.url.split('?')[0],
              }),
            },
            ...(config.nodeEnv === 'development'
              ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
              : {}),
          },
        }),
        SessionModule.forRoot({
          ...(session.strategy === 'jwt'
            ? {
                strategy: 'jwt' as const,
                jwt: {
                  keys: session.jwtKeys,
                  ...(session.jwtActiveKid ? { activeKid: session.jwtActiveKid } : {}),
                  ...(session.jwtMaxBytes ? { maxBytes: session.jwtMaxBytes } : {}),
                },
              }
            : {
                strategy: 'redis' as const,
                ...(options.redis
                  ? { redis: options.redis }
                  : { redisUrl: session.redisUrl as string }),
              }),
          serviceKeys: config.serviceKeys,
        }),
        ThrottlerModule.forRoot([
          { name: 'default', ttl: config.rateLimit.ttlMs, limit: config.rateLimit.max },
        ]),
        TerminusModule.forRoot({ errorLogStyle: 'json' }),
        ScheduleModule.forRoot(),
      ],
      controllers: [
        MeNotificationsController,
        PushController,
        InternalController,
        AdminTemplatesController,
        AdminLayoutsController,
        AdminMessagesController,
        HealthController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        {
          provide: ContentRepository,
          useFactory: () => options.repository ?? new PrismaContentRepository(config.databaseUrl),
        },
        {
          provide: PROVIDER_CATALOG,
          useFactory: () => options.catalog ?? defaultCatalog(config),
        },
        {
          provide: PUBSUB,
          useFactory: (): PubSub =>
            options.pubsub ??
            (config.redisUrl ? RedisPubSub.fromUrl(config.redisUrl) : new LocalPubSub()),
        },
        ChannelRegistry,
        StreamHub,
        NotificationService,
        PresenceService,
        TemplateService,
        MessageService,
        PurgeService,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
