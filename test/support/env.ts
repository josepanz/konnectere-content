import { createHash } from 'node:crypto';

export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export const API_KEY = 'test-api-key-crm';
export const OTHER_API_KEY = 'test-api-key-admin';
export const ENC_KEY = Buffer.alloc(32, 5).toString('base64');
export const ENC_KEY_2 = Buffer.alloc(32, 6).toString('base64');

/** Origen del shell en los tests (`APP_BASE_URL`): las mutaciones con sesión lo mandan como un navegador. */
export const TEST_ORIGIN = 'http://localhost:5173';

/** Entorno base de tests: providers `log`, sesión redis (cliente falso), purga programada apagada. */
export function testEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    SESSION_STRATEGY: 'redis',
    REDIS_URL: 'redis://localhost:6379',
    APP_BASE_URL: TEST_ORIGIN,
    SERVICE_API_KEYS: `crm:${sha(API_KEY)},admin:${sha(OTHER_API_KEY)}`,
    CONTENT_ENCRYPTION_KEYS: `k1:${ENC_KEY}`,
    EMAIL_PROVIDERS: 'log',
    SMS_PROVIDERS: 'log',
    PUSH_PROVIDERS: 'log',
    PURGE_ENABLED: 'false',
    SEED_DEFAULT_RULES: 'false',
    RATE_LIMIT_MAX: '100000',
    ...extra,
  };
}
