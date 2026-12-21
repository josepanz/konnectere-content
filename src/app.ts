import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import type { LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, type AppModuleOptions } from './app.module.js';
import { configureApp, GLOBAL_PREFIX } from './bootstrap.js';

export { AppModule, type AppModuleOptions } from './app.module.js';
export { APP_CONFIG, loadConfig, type AppConfig } from './config/app-config.js';
export { GLOBAL_PREFIX } from './bootstrap.js';

export interface CreateAppOptions extends AppModuleOptions {
  /** Prefijo global de rutas. Por defecto `GLOBAL_PREFIX`. */
  prefix?: string;
  /** Logger alternativo (p. ej. el del host). Por defecto, pino configurado por `LOG_LEVEL`. */
  logger?: LoggerService;
  /** Adaptador HTTP; hoy solo `express`. */
  adapter?: 'express';
}

function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

/**
 * Crea la aplicaci�n configurada igual que `main.ts` (pipes, filtros, CSRF, cookies, prefijo global, Swagger y
 * shutdown hooks) pero sin `listen`: el llamador decide c�mo exponerla (puerto propio o montada en un host).
 * `env` permite configurar cada BFF sin compartir `process.env` con otros en el mismo proceso.
 */
export async function createApp(options: CreateAppOptions = {}): Promise<NestExpressApplication> {
  const { prefix, logger, adapter = 'express', ...moduleOptions } = options;
  if (adapter !== 'express') throw new Error(`Adaptador no soportado: ${String(adapter)}`);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(moduleOptions), {
    bufferLogs: true,
  });
  configureApp(app, packageVersion(), {
    prefix: prefix ?? GLOBAL_PREFIX,
    ...(logger ? { logger } : {}),
  });
  return app;
}
