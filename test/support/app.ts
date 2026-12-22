import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  cookieNames,
  type CookieNames,
  type RedisLike,
  type StoredSession,
} from '@konnectere/bff-kit';
import { AppModule, type AppModuleOptions } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { LocalPubSub } from '../../src/notifications/stream.hub.js';
import { MemoryMessagingRepository } from './memory.messaging.js';
import { MemoryContentRepository } from './memory.repository.js';
import { testEnv } from './env.js';

export { TEST_ORIGIN } from './env.js';

export const SID = 'sid-aaaaaaaaaaaaaaaaaaaa';
export const SID_ADMIN = 'sid-admin-aaaaaaaaaaaa';
export const SID_VIEWER = 'sid-viewer-aaaaaaaaaaa';
export const CSRF = 'csrf-token-for-tests';

export function session(
  sid: string,
  userId: string,
  permissions: string[],
  expiresAt = Date.now() + 3_600_000,
): StoredSession {
  return {
    sid,
    userId,
    provider: 'test',
    authMethod: 'local',
    username: userId,
    roles: [],
    permissions: permissions as StoredSession['permissions'],
    expiresAt,
    createdAt: Date.now(),
    tokens: { accessToken: 't', accessTokenExpiresAt: Date.now() + 1000 },
  };
}

/** Redis falso sólo-lectura con sesiones precargadas. */
export function fakeRedis(sessions: StoredSession[]): RedisLike & { ping(): Promise<string> } {
  const map = new Map(sessions.map((s) => [`knx:sess:${s.sid}`, JSON.stringify(s)]));
  return {
    get: (key: string) => Promise.resolve(map.get(key) ?? null),
    ping: () => Promise.resolve('PONG'),
  };
}

/**
 * Cookies de una sesión con los nombres de la configuración (por defecto `knx_sid` y `__Host-knx_csrf`, porque
 * `COOKIE_SECURE` vale `true` si no se define).
 */
export const cookie = (sid: string, names: CookieNames = cookieNames()) =>
  `${names.session}=${sid}; ${names.csrf}=${CSRF}`;

export interface TestApp {
  app: NestExpressApplication;
  repo: MemoryContentRepository;
  messaging: MemoryMessagingRepository;
}

export async function createTestApp(
  options: AppModuleOptions & {
    extraEnv?: Record<string, string>;
    sessions?: StoredSession[];
  } = {},
): Promise<TestApp> {
  const repo =
    (options.repository as MemoryContentRepository | undefined) ?? new MemoryContentRepository();
  const messaging =
    (options.messagingRepository as MemoryMessagingRepository | undefined) ??
    new MemoryMessagingRepository();
  const sessions = options.sessions ?? [
    session(SID, 'user-1', []),
    session(SID_ADMIN, 'admin-1', [
      'content:templates.read',
      'content:templates.write',
      'content:messages.read',
      'content:messages.read-content',
      'content:notifications.send',
      'content:broadcasts.read',
      'content:broadcasts.write',
      'content:announcements.read',
      'content:announcements.write',
      'content:events.read',
      'content:events.write',
      'content:rules.read',
      'content:rules.write',
    ]),
    session(SID_VIEWER, 'viewer-1', ['content:messages.read']),
  ];
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.forRoot({
        env: testEnv(options.extraEnv),
        redis: fakeRedis(sessions),
        repository: repo,
        messagingRepository: messaging,
        ...(options.imageStorage ? { imageStorage: options.imageStorage } : {}),
        ...(options.catalog ? { catalog: options.catalog } : {}),
        // Sin Redis real en tests: SSE local salvo que el test pida otro transporte.
        pubsub: options.pubsub ?? new LocalPubSub(),
      }),
    ],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, 'test');
  await app.init();
  return { app, repo, messaging };
}
