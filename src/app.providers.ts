import type { Provider } from '@nestjs/common';
import type { AppModuleOptions } from './app.module.js';
import type { AppConfig } from './config/app-config.js';
import { ContentRepository } from './repository/content.repository.js';
import { MessagingRepository } from './repository/messaging.repository.js';
import { PrismaBase } from './repository/prisma-base.js';
import { PrismaMessagingRepository } from './repository/prisma-messaging.repository.js';
import { DisabledImageStorage, IMAGE_STORAGE, type ImageStorage } from './storage/image-storage.js';
import { LocalImageStorage } from './storage/local-storage.js';
import { S3ImageStorage } from './storage/s3-storage.js';
import {
  ClaimsRecipientResolver,
  HttpRecipientResolver,
  RECIPIENT_RESOLVER,
  type RecipientResolver,
} from './targeting/recipient-resolver.js';

/** Proveedores de mensajería avanzada: repositorio, storage de imágenes y resolución de destinatarios. */
export function messagingProviders(options: AppModuleOptions, config: AppConfig): Provider[] {
  return [
    {
      provide: MessagingRepository,
      inject: [ContentRepository],
      useFactory: (content: ContentRepository): MessagingRepository => {
        if (options.messagingRepository) return options.messagingRepository;
        if (content instanceof PrismaBase) return new PrismaMessagingRepository(content.prisma);
        throw new Error('Falta `messagingRepository` para un repositorio que no es Prisma');
      },
    },
    {
      provide: IMAGE_STORAGE,
      useFactory: (): ImageStorage => {
        if (options.imageStorage) return options.imageStorage;
        const { storage } = config.messaging;
        if (storage.driver === 's3') return new S3ImageStorage(storage.s3);
        if (storage.driver === 'local') return new LocalImageStorage(storage.local);
        return new DisabledImageStorage();
      },
    },
    {
      provide: RECIPIENT_RESOLVER,
      inject: [ContentRepository],
      useFactory: (content: ContentRepository): RecipientResolver =>
        config.messaging.recipients.resolver === 'http'
          ? new HttpRecipientResolver(content, config)
          : new ClaimsRecipientResolver(content, config),
    },
  ];
}
