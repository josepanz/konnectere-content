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
    expect(
      loadConfig(testEnv({ NODE_ENV: 'production', ALLOW_LOG_PROVIDERS: 'true' })).swaggerEnabled,
    ).toBe(false);
  });
  it('cookies y orígenes del env de la app (COOKIE_PREFIX, ALLOWED_ORIGINS, APP_BASE_URL)', () => {
    const config = loadConfig(testEnv());
    expect(config.cookies).toEqual({ prefix: 'knx', secure: true });
    expect(config.origins).toEqual({
      allowedOrigins: ['http://localhost:5173'],
      allowSameSite: false,
    });
    const acme = loadConfig(
      testEnv({
        COOKIE_PREFIX: 'acme',
        COOKIE_SECURE: 'false',
        COOKIE_DOMAIN: 'acme.test',
        ALLOWED_ORIGINS: 'https://app.acme.test,https://admin.acme.test',
        CSRF_ALLOW_SAME_SITE: 'true',
      }),
    );
    expect(acme.cookies).toEqual({ prefix: 'acme', secure: false, domain: 'acme.test' });
    expect(acme.origins).toEqual({
      allowedOrigins: ['https://app.acme.test', 'https://admin.acme.test'],
      allowSameSite: true,
    });
    expect(() => loadConfig(testEnv({ COOKIE_PREFIX: 'a' }))).toThrow(ConfigError);
    expect(() => loadConfig(testEnv({ CSRF_ALLOW_SAME_SITE: 'quizas' }))).toThrow(ConfigError);
  });

  describe('proveedor log en production', () => {
    const prod = (extra: Record<string, string> = {}) =>
      testEnv({ NODE_ENV: 'production', ...extra });
    it('falla al arrancar si un canal habilitado sólo tiene log y nombra las variables', () => {
      expect(() => loadConfig(prod())).toThrow(/EMAIL_PROVIDERS, SMS_PROVIDERS, PUSH_PROVIDERS/);
      expect(() => loadConfig(prod({ EMAIL_PROVIDERS: 'smtp', SMTP_HOST: 'h' }))).toThrow(
        /SMS_PROVIDERS, PUSH_PROVIDERS/,
      );
    });
    it('se acepta con ALLOW_LOG_PROVIDERS=true, con un proveedor real o con el canal deshabilitado', () => {
      expect(() => loadConfig(prod({ ALLOW_LOG_PROVIDERS: 'true' }))).not.toThrow();
      expect(() =>
        loadConfig(
          prod({
            EMAIL_PROVIDERS: 'smtp,log',
            SMTP_HOST: 'h',
            SMS_PROVIDERS: '',
            PUSH_PROVIDERS: '',
          }),
        ),
      ).not.toThrow();
    });
    it('en development/test log sigue permitido', () => {
      expect(() => loadConfig(testEnv())).not.toThrow();
    });
  });
  it('SEED_DEFAULT_TEMPLATES: false en production y true en dev/test, con override explícito', () => {
    const base = { ALLOW_LOG_PROVIDERS: 'true' };
    expect(loadConfig(testEnv()).seedDefaultTemplates).toBe(true);
    expect(loadConfig(testEnv({ NODE_ENV: 'production', ...base })).seedDefaultTemplates).toBe(
      false,
    );
    expect(
      loadConfig(testEnv({ NODE_ENV: 'production', SEED_DEFAULT_TEMPLATES: 'true', ...base }))
        .seedDefaultTemplates,
    ).toBe(true);
    expect(loadConfig(testEnv({ SEED_DEFAULT_TEMPLATES: 'false' })).seedDefaultTemplates).toBe(
      false,
    );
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
