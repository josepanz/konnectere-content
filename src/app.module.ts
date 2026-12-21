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
  TelemetryModule,
  type RedisLike,
} from '@konnectere/bff-kit';
import { LoggerModule } from 'nestjs-pino';
import {
  AdminAnnouncementsController,
  MeAnnouncementsController,
} from './announcements/announcement.controllers.js';
import { AnnouncementService } from './announcements/announcement.service.js';
import { AdminBroadcastsController } from './broadcasts/broadcast.controller.js';
import { BroadcastService } from './broadcasts/broadcast.service.js';
import { DeviceService } from './devices/device.service.js';
import { AdminEventsController, MePreferencesController } from './events/event.controllers.js';
import { EventService } from './events/event.service.js';
import { PreferencesService } from './events/preferences.service.js';
import { JobsService } from './jobs/jobs.service.js';
import { SmsStatusService } from './jobs/sms-status.service.js';
import { InternalMessagingController } from './messages/internal-messaging.controller.js';
import { MessagingRepository } from './repository/messaging.repository.js';
import type { ImageStorage } from './storage/image-storage.js';
import { PushTopicService } from './push/topic.service.js';
import { messagingProviders } from './app.providers.js';
import { ImageService } from './storage/image.service.js';
import { LocalStorageController } from './storage/local-storage.controller.js';
import {
  AdminLayoutsController,
  AdminMessagesController,
  AdminTemplatesController,
} from './admin/admin.controllers.js';
import { defaultCatalog } from './channels/catalog.js';
import { ChannelRegistry } from './channels/registry.js';
import { PROVIDER_CATALOG, type ProviderCatalog } from './channels/types.js';
import { rulesControllers, rulesProviders } from './rules/rules.module-parts.js';
import { auditWiring } from './audit/audit-wiring.js';
import { pinoHttpOptions, sessionModuleOptions } from './app.module-options.js';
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
  /** Repositorio de broadcasts/anuncios/eventos alternativo (tests); por defecto Prisma sobre el mismo cliente. */
  messagingRepository?: MessagingRepository;
  /** Storage de imágenes alternativo (tests). */
  imageStorage?: ImageStorage;
  /** Catálogo de providers alternativo (tests). */
  catalog?: ProviderCatalog;
  /** Pub/sub alternativo (tests); por defecto Redis si hay `REDIS_URL`, si no local. */
  pubsub?: PubSub;
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const env = options.env ?? process.env;
    const config: AppConfig = loadConfig(env);
    // Un solo repositorio (y cliente de Prisma) para la DI y el módulo de auditoría.
    const repository = options.repository ?? new PrismaContentRepository(config.databaseUrl);
    const audit = auditWiring(env, repository);
    return {
      module: AppModule,
      imports: [
        // OpenTelemetry opcional (OTEL_ENABLED): lee el env de la app, no process.env (modo allinone).
        TelemetryModule.forRoot({ env, serviceName: 'content' }),
        LoggerModule.forRoot({ pinoHttp: pinoHttpOptions(config) }),
        SessionModule.forRoot(sessionModuleOptions(config, options.redis)),
        ...audit.imports,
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
        AdminBroadcastsController,
        AdminAnnouncementsController,
        MeAnnouncementsController,
        AdminEventsController,
        MePreferencesController,
        InternalMessagingController,
        ...rulesControllers,
        LocalStorageController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        {
          provide: ContentRepository,
          useValue: repository,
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
        ...messagingProviders(options, config),
        ...audit.providers,
        ChannelRegistry,
        StreamHub,
        NotificationService,
        PresenceService,
        TemplateService,
        MessageService,
        PurgeService,
        ImageService,
        BroadcastService,
        AnnouncementService,
        EventService,
        PreferencesService,
        DeviceService,
        PushTopicService,
        SmsStatusService,
        ...rulesProviders,
        JobsService,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
