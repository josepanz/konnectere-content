import {
  cookieSettingsFromEnv,
  type CookieSettings,
  originPolicyFromEnv,
  type OriginPolicy,
  parseServiceApiKeys,
} from '@konnectere/bff-kit';
import { z } from 'zod';
import { ConfigError } from './config-error.js';
import { type MessagingConfig, loadMessagingConfig } from './messaging-config.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

const bool = (fallback: boolean) => z.stringbool().default(fallback);
const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    );
const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(emptyToUndefined, schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3004),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: bool(false),
  SWAGGER_ENABLED: optional(z.stringbool()),

  DATABASE_URL: z.string().min(1),

  SESSION_STRATEGY: z.enum(['redis', 'jwt']).default('redis'),
  REDIS_URL: optional(z.string()),
  SESSION_JWT_KEYS: optional(z.string()),
  SESSION_JWT_ACTIVE_KID: optional(z.string()),
  SESSION_JWT_MAX_BYTES: optional(z.coerce.number().int().positive()),

  SERVICE_API_KEYS: optional(z.string()),

  CONTENT_ENCRYPTION_KEYS: optional(z.string()),
  CONTENT_ENCRYPTION_ACTIVE_KEY_ID: optional(z.string()),
  CONTENT_AUDIT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),

  NOTIFICATION_READ_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
  PURGE_ENABLED: bool(true),
  PURGE_CRON: z.string().default('0 3 * * *'),
  DEFAULT_LOCALE: z.string().default('es'),
  DEFAULT_BRAND_ID: z.string().default('default'),
  /** Sin valor: `true` en development/test y `false` en production. */
  SEED_DEFAULT_TEMPLATES: optional(z.stringbool()),
  MESSAGE_PENDING_RETRY_SECONDS: z.coerce.number().int().min(1).default(120),
  ALLOW_LOG_PROVIDERS: bool(false),
  SSE_MAX_CONNECTIONS_PER_USER: z.coerce.number().int().min(1).default(5),

  RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),

  EMAIL_PROVIDERS: list('log'),
  EMAIL_FROM: z.string().default('Konnectere <no-reply@example.test>'),
  SMTP_HOST: optional(z.string()),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: bool(false),
  SMTP_USER: optional(z.string()),
  SMTP_PASS: optional(z.string()),
  HEALTH_SMTP_VERIFY: bool(false),

  SMS_PROVIDERS: list('log'),
  SMS_HTTP_URL: optional(z.url()),
  SMS_HTTP_METHOD: z.enum(['POST', 'PUT', 'PATCH']).default('POST'),
  SMS_HTTP_HEADERS: z.string().default('{}'),
  SMS_HTTP_BODY_TEMPLATE: z.string().default('{"to":"{to}","text":"{text}"}'),
  SMS_HTTP_ID_PATH: z.string().default('id'),
  SMS_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  PUSH_PROVIDERS: list('log'),
  VAPID_PUBLIC_KEY: optional(z.string()),
  VAPID_PRIVATE_KEY: optional(z.string()),
  VAPID_SUBJECT: z.string().default('mailto:admin@example.test'),
  FCM_CREDENTIALS_JSON: optional(z.string()),
  FCM_CREDENTIALS_FILE: optional(z.string()),
});

export interface EncryptionKey {
  keyId: string;
  /** 32 bytes. */
  key: Buffer;
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  logLevel: string;
  trustProxy: boolean;
  swaggerEnabled: boolean;
  databaseUrl: string;
  /** Cookies del ecosistema (`COOKIE_PREFIX`, `COOKIE_SECURE`, `COOKIE_DOMAIN`): las mismas que emite auth-bff. */
  cookies: CookieSettings;
  /** Orígenes aceptados en mutaciones con sesión (`ALLOWED_ORIGINS` o el de `APP_BASE_URL`, `CSRF_ALLOW_SAME_SITE`). */
  origins: OriginPolicy;
  session: {
    strategy: 'redis' | 'jwt';
    redisUrl?: string;
    jwtKeys: { kid: string; secret: string }[];
    jwtActiveKid?: string;
    jwtMaxBytes?: number;
  };
  /** Redis para el fan-out del SSE (si hay `REDIS_URL`, aunque la sesión sea jwt). */
  redisUrl?: string;
  serviceKeys: ReadonlyMap<string, string>;
  encryption: { keys: EncryptionKey[]; activeKeyId?: string; retentionDays: number };
  notifications: { readRetentionDays: number; sseMaxPerUser: number };
  purge: { enabled: boolean; cron: string };
  defaultLocale: string;
  defaultBrandId: string;
  seedDefaultTemplates: boolean;
  /** Un mensaje PENDING más viejo que esto se reintenta al repetir su Idempotency-Key. */
  pendingRetryMs: number;
  rateLimit: { ttlMs: number; max: number };
  email: {
    providers: string[];
    from: string;
    smtp: { host?: string; port: number; secure: boolean; user?: string; pass?: string };
    healthVerify: boolean;
  };
  sms: {
    providers: string[];
    http: {
      url?: string;
      method: 'POST' | 'PUT' | 'PATCH';
      headers: Record<string, string>;
      bodyTemplate: unknown;
      idPath: string;
      timeoutMs: number;
    };
  };
  push: {
    providers: string[];
    vapid: { publicKey?: string; privateKey?: string; subject: string };
    fcm: { credentialsJson?: string; credentialsFile?: string };
  };
  /** Segmentación, programación, anuncios, imágenes, dispositivos y estado de entrega. */
  messaging: MessagingConfig;
}

export { ConfigError };

function parseKeyList(raw: string | undefined, name: string): { id: string; value: string }[] {
  return (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf(':');
      if (index <= 0) throw new ConfigError(`${name} debe tener el formato id:valor[,id:valor]`);
      return { id: part.slice(0, index), value: part.slice(index + 1) };
    });
}

function parseJsonObject(raw: string, name: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // cae al error común
  }
  throw new ConfigError(`${name} debe ser un objeto JSON`);
}

function parseServiceKeys(raw: string | undefined): ReadonlyMap<string, string> {
  try {
    return parseServiceApiKeys(raw);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'SERVICE_API_KEYS inválida');
  }
}

type Env = z.infer<typeof envSchema>;

function parseEnv(env: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new ConfigError(`Configuración inválida:\n- ${issues.join('\n- ')}`);
  }
  return parsed.data;
}

function buildSession(e: Env): AppConfig['session'] {
  if (e.SESSION_STRATEGY === 'redis' && !e.REDIS_URL) {
    throw new ConfigError('SESSION_STRATEGY=redis requiere REDIS_URL');
  }
  const jwtKeys = parseKeyList(e.SESSION_JWT_KEYS, 'SESSION_JWT_KEYS').map(({ id, value }) => ({
    kid: id,
    secret: value,
  }));
  if (e.SESSION_STRATEGY === 'jwt' && jwtKeys.length === 0) {
    throw new ConfigError('SESSION_STRATEGY=jwt requiere SESSION_JWT_KEYS');
  }
  return {
    strategy: e.SESSION_STRATEGY,
    ...(e.REDIS_URL ? { redisUrl: e.REDIS_URL } : {}),
    jwtKeys,
    ...(e.SESSION_JWT_ACTIVE_KID ? { jwtActiveKid: e.SESSION_JWT_ACTIVE_KID } : {}),
    ...(e.SESSION_JWT_MAX_BYTES ? { jwtMaxBytes: e.SESSION_JWT_MAX_BYTES } : {}),
  };
}

function buildEncryption(e: Env): AppConfig['encryption'] {
  const keys = parseKeyList(e.CONTENT_ENCRYPTION_KEYS, 'CONTENT_ENCRYPTION_KEYS').map(
    ({ id, value }) => {
      const key = Buffer.from(value, 'base64');
      if (key.length !== 32) {
        throw new ConfigError(
          `CONTENT_ENCRYPTION_KEYS: la clave ${id} debe tener 32 bytes (base64)`,
        );
      }
      return { keyId: id, key };
    },
  );
  if (
    e.CONTENT_ENCRYPTION_ACTIVE_KEY_ID &&
    !keys.some((k) => k.keyId === e.CONTENT_ENCRYPTION_ACTIVE_KEY_ID)
  ) {
    throw new ConfigError('CONTENT_ENCRYPTION_ACTIVE_KEY_ID no está en CONTENT_ENCRYPTION_KEYS');
  }
  return {
    keys,
    ...(e.CONTENT_ENCRYPTION_ACTIVE_KEY_ID
      ? { activeKeyId: e.CONTENT_ENCRYPTION_ACTIVE_KEY_ID }
      : {}),
    retentionDays: e.CONTENT_AUDIT_RETENTION_DAYS,
  };
}

function buildSms(e: Env): AppConfig['sms'] {
  const headers = parseJsonObject(e.SMS_HTTP_HEADERS, 'SMS_HTTP_HEADERS');
  let bodyTemplate: unknown;
  try {
    bodyTemplate = JSON.parse(e.SMS_HTTP_BODY_TEMPLATE);
  } catch {
    throw new ConfigError('SMS_HTTP_BODY_TEMPLATE debe ser JSON válido');
  }
  return {
    providers: e.SMS_PROVIDERS,
    http: {
      ...(e.SMS_HTTP_URL ? { url: e.SMS_HTTP_URL } : {}),
      method: e.SMS_HTTP_METHOD,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])),
      bodyTemplate,
      idPath: e.SMS_HTTP_ID_PATH,
      timeoutMs: e.SMS_HTTP_TIMEOUT_MS,
    },
  };
}

/** Cada proveedor activado exige sus credenciales/endpoint. */
function assertProviderRequirements(e: Env): void {
  if (e.EMAIL_PROVIDERS.includes('smtp') && !e.SMTP_HOST) {
    throw new ConfigError('EMAIL_PROVIDERS incluye smtp: requiere SMTP_HOST');
  }
  if (e.SMS_PROVIDERS.includes('http') && !e.SMS_HTTP_URL) {
    throw new ConfigError('SMS_PROVIDERS incluye http: requiere SMS_HTTP_URL');
  }
  if (e.PUSH_PROVIDERS.includes('webpush') && !(e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY)) {
    throw new ConfigError(
      'PUSH_PROVIDERS incluye webpush: requiere VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY',
    );
  }
  if (e.PUSH_PROVIDERS.includes('fcm') && !(e.FCM_CREDENTIALS_JSON || e.FCM_CREDENTIALS_FILE)) {
    throw new ConfigError(
      'PUSH_PROVIDERS incluye fcm: requiere FCM_CREDENTIALS_JSON o FCM_CREDENTIALS_FILE',
    );
  }
}

/**
 * En producción un canal cuyo único proveedor es `log` marcaría como enviados mensajes que nunca salen.
 * Se puede deshabilitar el canal (lista vacía) o aceptar el riesgo con `ALLOW_LOG_PROVIDERS=true`.
 */
function assertNoLogOnlyChannels(e: Env, isProduction: boolean): void {
  if (!isProduction || e.ALLOW_LOG_PROVIDERS) return;
  const channels = [
    ['EMAIL_PROVIDERS', e.EMAIL_PROVIDERS],
    ['SMS_PROVIDERS', e.SMS_PROVIDERS],
    ['PUSH_PROVIDERS', e.PUSH_PROVIDERS],
  ] as const;
  const bad = channels.filter(([, ids]) => ids.length > 0 && ids.every((id) => id === 'log'));
  if (bad.length > 0) {
    throw new ConfigError(
      `${bad.map(([name]) => name).join(', ')}: en production el proveedor "log" no envía nada ` +
        'pero los mensajes quedarían ACCEPTED. Configurá un proveedor real, dejá la variable vacía ' +
        'para deshabilitar el canal o definí ALLOW_LOG_PROVIDERS=true para aceptarlo explícitamente.',
    );
  }
}

function buildEmail(e: Env): AppConfig['email'] {
  return {
    providers: e.EMAIL_PROVIDERS,
    from: e.EMAIL_FROM,
    smtp: {
      ...(e.SMTP_HOST ? { host: e.SMTP_HOST } : {}),
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE,
      ...(e.SMTP_USER ? { user: e.SMTP_USER } : {}),
      ...(e.SMTP_PASS ? { pass: e.SMTP_PASS } : {}),
    },
    healthVerify: e.HEALTH_SMTP_VERIFY,
  };
}

function buildPush(e: Env): AppConfig['push'] {
  return {
    providers: e.PUSH_PROVIDERS,
    vapid: {
      ...(e.VAPID_PUBLIC_KEY ? { publicKey: e.VAPID_PUBLIC_KEY } : {}),
      ...(e.VAPID_PRIVATE_KEY ? { privateKey: e.VAPID_PRIVATE_KEY } : {}),
      subject: e.VAPID_SUBJECT,
    },
    fcm: {
      ...(e.FCM_CREDENTIALS_JSON ? { credentialsJson: e.FCM_CREDENTIALS_JSON } : {}),
      ...(e.FCM_CREDENTIALS_FILE ? { credentialsFile: e.FCM_CREDENTIALS_FILE } : {}),
    },
  };
}

/** Valida el entorno y devuelve la configuración tipada. Lanza `ConfigError` con todos los problemas. */
/** Cookies desde el `env` aislado de la app (en allinone se comparten entre módulos). */
function buildCookies(env: Record<string, string | undefined>): CookieSettings {
  try {
    return cookieSettingsFromEnv(env);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'COOKIE_* inválida');
  }
}

function buildOrigins(env: Record<string, string | undefined>): OriginPolicy {
  try {
    return originPolicyFromEnv(env);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'ALLOWED_ORIGINS inválida');
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const e = parseEnv(env);
  const isProduction = e.NODE_ENV === 'production';
  const session = buildSession(e);
  const encryption = buildEncryption(e);
  const sms = buildSms(e);
  assertProviderRequirements(e);
  assertNoLogOnlyChannels(e, isProduction);

  return {
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    swaggerEnabled: e.SWAGGER_ENABLED ?? !isProduction,
    databaseUrl: e.DATABASE_URL,
    cookies: buildCookies(env),
    origins: buildOrigins(env),
    session,
    ...(e.REDIS_URL ? { redisUrl: e.REDIS_URL } : {}),
    serviceKeys: parseServiceKeys(e.SERVICE_API_KEYS),
    encryption,
    notifications: {
      readRetentionDays: e.NOTIFICATION_READ_RETENTION_DAYS,
      sseMaxPerUser: e.SSE_MAX_CONNECTIONS_PER_USER,
    },
    purge: { enabled: e.PURGE_ENABLED, cron: e.PURGE_CRON },
    defaultLocale: e.DEFAULT_LOCALE,
    defaultBrandId: e.DEFAULT_BRAND_ID,
    seedDefaultTemplates: e.SEED_DEFAULT_TEMPLATES ?? !isProduction,
    pendingRetryMs: e.MESSAGE_PENDING_RETRY_SECONDS * 1000,
    rateLimit: { ttlMs: e.RATE_LIMIT_TTL_SECONDS * 1000, max: e.RATE_LIMIT_MAX },
    email: buildEmail(e),
    sms,
    push: buildPush(e),
    messaging: loadMessagingConfig(env, isProduction),
  };
}
