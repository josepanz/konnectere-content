import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './app-config.js';
import { ENC_KEY, testEnv } from '../../test/support/env.js';

describe('loadConfig', () => {
  it('carga defaults y parsea claves M2M y de cifrado', () => {
    const config = loadConfig(testEnv());
    expect(config.port).toBe(3004);
    expect(config.serviceKeys.has('crm')).toBe(true);
    expect(config.encryption.keys[0]?.keyId).toBe('k1');
    expect(config.swaggerEnabled).toBe(true);
    expect(config.redisUrl).toBe('redis://localhost:6379');
    expect(loadConfig(testEnv({ NODE_ENV: 'production' })).swaggerEnabled).toBe(false);
  });
  it.each([
    [{ DATABASE_URL: '' }, /DATABASE_URL/],
    [{ SESSION_STRATEGY: 'redis', REDIS_URL: '' }, /requiere REDIS_URL/],
    [{ SESSION_STRATEGY: 'jwt', SESSION_JWT_KEYS: '' }, /SESSION_JWT_KEYS/],
    [{ SESSION_STRATEGY: 'jwt', SESSION_JWT_KEYS: 'sinformato' }, /kid:secret|id:valor/],
    [{ SERVICE_API_KEYS: 'x:nothex' }, /SERVICE_API_KEYS/],
    [{ CONTENT_ENCRYPTION_KEYS: 'k:AAAA' }, /32 bytes/],
    [{ CONTENT_ENCRYPTION_ACTIVE_KEY_ID: 'otra' }, /ACTIVE_KEY_ID/],
    [{ EMAIL_PROVIDERS: 'smtp' }, /SMTP_HOST/],
    [{ SMS_PROVIDERS: 'http' }, /SMS_HTTP_URL/],
    [{ PUSH_PROVIDERS: 'webpush' }, /VAPID/],
    [{ PUSH_PROVIDERS: 'fcm' }, /FCM_CREDENTIALS/],
    [{ SMS_HTTP_HEADERS: '[1]' }, /objeto JSON/],
    [{ SMS_HTTP_BODY_TEMPLATE: '{' }, /JSON válido/],
  ])('rechaza %j', (extra, message) => {
    expect(() => loadConfig(testEnv(extra))).toThrow(message);
    expect(() => loadConfig(testEnv(extra))).toThrow(ConfigError);
  });
  it('acepta jwt sin Redis y providers completos', () => {
    const config = loadConfig(
      testEnv({
        SESSION_STRATEGY: 'jwt',
        REDIS_URL: '',
        SESSION_JWT_KEYS: `a:${ENC_KEY}`,
        SESSION_JWT_ACTIVE_KID: 'a',
        SESSION_JWT_MAX_BYTES: '3000',
        EMAIL_PROVIDERS: 'smtp,log',
        SMTP_HOST: 'localhost',
        SMTP_USER: 'u',
        SMTP_PASS: 'p',
        SMS_PROVIDERS: 'http',
        SMS_HTTP_URL: 'https://sms.example.test/send',
        SMS_HTTP_HEADERS: '{"authorization":"Bearer x"}',
        PUSH_PROVIDERS: 'webpush,fcm',
        VAPID_PUBLIC_KEY: 'pub',
        VAPID_PRIVATE_KEY: 'priv',
        FCM_CREDENTIALS_JSON: '{}',
        CONTENT_ENCRYPTION_ACTIVE_KEY_ID: 'k1',
      }),
    );
    expect(config.redisUrl).toBeUndefined();
    expect(config.session.jwtKeys).toHaveLength(1);
    expect(config.email.providers).toEqual(['smtp', 'log']);
    expect(config.sms.http.headers).toEqual({ authorization: 'Bearer x' });
    expect(config.push.vapid.publicKey).toBe('pub');
  });
  it('.env.template es una configuración válida', () => {
    const env = parseEnv(readFileSync(new URL('../../.env.template', import.meta.url), 'utf8'));
    const config = loadConfig(env);
    expect(config.port).toBe(3004);
    expect(config.serviceKeys.has('dev')).toBe(true);
    expect(config.encryption.keys[0]?.key.length).toBe(32);
  });
});
