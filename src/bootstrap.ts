import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { serviceVersionMiddleware } from '@konnectere/bff-kit';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';

export const GLOBAL_PREFIX = 'api/content/v1';

/** Configuración común a `main.ts` y a los tests e2e. */
export function configureApp(app: NestExpressApplication, version: string): void {
  const config = app.get<AppConfig>(APP_CONFIG);
  app.useLogger(app.get(Logger));
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.use(helmet());
  app.use(serviceVersionMiddleware(version));
  // El body de un email HTML puede ser grande; el resto de la API usa cuerpos chicos.
  // Un broadcast puede llevar hasta BROADCAST_CSV_MAX_ROWS selectores; el CSV de destinatarios llega como text/csv.
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('text', { type: 'text/csv', limit: '1mb' });
  app.setGlobalPrefix(GLOBAL_PREFIX);
  // CORS cerrado a propósito: el shell se sirve del mismo origen vía ingress (en dev, proxy de Vite).
  app.enableShutdownHooks();
  if (config.swaggerEnabled) setupSwagger(app, version);
}

function setupSwagger(app: INestApplication, version: string): void {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('konnectere-content')
      .setDescription('Comunicaciones (email, SMS, push) y centro de notificaciones')
      .setVersion(version)
      .addCookieAuth('knx_sid')
      .addApiKey({ type: 'apiKey', name: 'X-Api-Key', in: 'header' }, 'api-key')
      .build(),
  );
  SwaggerModule.setup(`${GLOBAL_PREFIX}/docs`, app, document);
}
