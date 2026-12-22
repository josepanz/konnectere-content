import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Params } from 'nestjs-pino';
import {
  activeTraceContext,
  traceLogFields,
  type RedisLike,
  type SessionModuleOptions,
} from '@konnectere/bff-kit';
import type { AppConfig } from './config/app-config.js';

const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

function requestIdOf(req: IncomingMessage): string {
  const incoming = req.headers['x-request-id'];
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  // Con OpenTelemetry activo el id por defecto es el traceId del span (igual que RequestIdMiddleware).
  const id =
    value && REQUEST_ID.test(value) ? value : (activeTraceContext()?.traceId ?? randomUUID());
  req.headers['x-request-id'] = id;
  return id;
}

/** Opciones de pino: nunca loguea cookies, claves ni contenido de mensajes; propaga `X-Request-Id`. */
export function pinoHttpOptions(config: AppConfig): NonNullable<Params['pinoHttp']> {
  return {
    level: config.logLevel,
    // traceId/spanId en cada línea dentro de un request trazado (OpenTelemetry activo); {} si no.
    mixin: () => traceLogFields(),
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
    genReqId: requestIdOf,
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
  };
}

export function sessionModuleOptions(config: AppConfig, redis?: RedisLike): SessionModuleOptions {
  const session = config.session;
  if (session.strategy === 'jwt') {
    return {
      strategy: 'jwt',
      jwt: {
        keys: session.jwtKeys,
        ...(session.jwtActiveKid ? { activeKid: session.jwtActiveKid } : {}),
        ...(session.jwtMaxBytes ? { maxBytes: session.jwtMaxBytes } : {}),
      },
      serviceKeys: config.serviceKeys,
      cookies: config.cookies,
      origins: config.origins,
    };
  }
  return {
    strategy: 'redis',
    ...(redis ? { redis } : { redisUrl: session.redisUrl as string }),
    serviceKeys: config.serviceKeys,
    cookies: config.cookies,
    origins: config.origins,
  };
}
