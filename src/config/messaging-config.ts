import { z } from 'zod';
import { ConfigError } from './config-error.js';

const bool = (fallback: boolean) => z.stringbool().default(fallback);
const num = (fallback: number, min = 1) => z.coerce.number().int().min(min).default(fallback);
const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(emptyToUndefined, schema.optional());
const csv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v) =>
      v
        .split(',')
        .map((i) => i.trim())
        .filter(Boolean),
    );

const schema = z.object({
  // Segmentación y destinatarios
  RECIPIENT_RESOLVER: z.enum(['claims', 'http']).default('claims'),
  RECIPIENT_HTTP_URL: optional(z.url()),
  RECIPIENT_HTTP_HEADERS: z.string().default('{}'),
  RECIPIENT_HTTP_TIMEOUT_MS: num(5000),
  RECIPIENT_MAX: num(100_000),
  BROADCAST_CSV_MAX_ROWS: num(5000),
  BROADCAST_CSV_COLUMNS: z.string().default('user=userId,tenant=tenant,group=group,unit=unit'),
  // Programación
  BROADCAST_SCHEDULER_ENABLED: bool(true),
  BROADCAST_SCHEDULER_CRON: z.string().default('* * * * *'),
  BROADCAST_STUCK_MINUTES: num(10),
  // Motor de reglas de notificación
  RULES_ENGINE_ENABLED: bool(true),
  EVENT_CONTEXT_MAX_BYTES: num(32_768, 256),
  EVENT_SYNC_MAX_RECIPIENTS: num(500),
  EVENT_EMISSION_RETENTION_DAYS: num(90),
  RULES_MAX_PER_EVENT: num(50),
  RULE_RECIPIENT_SPECS_MAX: num(20),
  EVENT_QUEUE_CRON: z.string().default('* * * * *'),
  /** Alias `idM2M=prefijoEvento` (coma): el source/prefijo de eventos de un servicio si difiere de su id. */
  EVENT_SOURCE_ALIASES: z.string().default(''),
  SEED_DEFAULT_RULES: bool(true),
  // Enlaces
  ACTION_URL_ALLOWED_HOSTS: csv(''),
  // Anuncios
  ANNOUNCEMENT_MAX_DAILY_CAP: num(5),
  ANNOUNCEMENT_DEFAULT_DAILY_CAP: num(1),
  ANNOUNCEMENT_TIMEZONE: z.string().default('UTC'),
  // Imágenes
  STORAGE_DRIVER: z.enum(['none', 'local', 's3']).default('none'),
  STORAGE_LOCAL_DIR: z.string().default('./data/uploads'),
  STORAGE_LOCAL_SECRET: optional(z.string().min(16)),
  STORAGE_PUBLIC_BASE_URL: optional(z.url()),
  S3_ENDPOINT: optional(z.url()),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: optional(z.string()),
  S3_ACCESS_KEY_ID: optional(z.string()),
  S3_SECRET_ACCESS_KEY: optional(z.string()),
  S3_FORCE_PATH_STYLE: bool(true),
  IMAGE_MAX_BYTES: num(2_097_152),
  IMAGE_ALLOWED_TYPES: csv('image/png,image/jpeg,image/webp,image/gif'),
  IMAGE_UPLOAD_URL_TTL_SECONDS: num(300, 30),
  IMAGE_URL_TTL_SECONDS: num(300, 30),
  // Dispositivos
  DEVICE_RETENTION_DAYS: num(180),
  DEVICE_MAX_PER_USER: num(20),
  DEVICE_FINGERPRINT_PEPPER: optional(z.string()),
  DEVICE_ALERT_FIRST_LOGIN: bool(false),
  // Estado de entrega de SMS
  SMS_STATUS_POLL_ENABLED: bool(true),
  SMS_STATUS_POLL_CRON: z.string().default('*/2 * * * *'),
  SMS_STATUS_MAX_AGE_HOURS: num(48),
  SMS_STATUS_MIN_INTERVAL_SECONDS: num(60),
  SMS_HTTP_STATUS_URL: optional(z.url()),
  SMS_HTTP_STATUS_PATH: z.string().default('status'),
  SMS_HTTP_STATUS_DELIVERED: csv('delivered,DELIVERED,DELIVRD'),
  SMS_HTTP_STATUS_FAILED: csv('failed,FAILED,UNDELIVERED,REJECTED,EXPIRED'),
});

export interface MessagingConfig {
  recipients: {
    resolver: 'claims' | 'http';
    http: { url?: string; headers: Record<string, string>; timeoutMs: number };
    max: number;
  };
  csv: { maxRows: number; columns: { user: string; tenant: string; group: string; unit: string } };
  scheduler: { enabled: boolean; cron: string; stuckMs: number };
  rules: {
    enabled: boolean;
    contextMaxBytes: number;
    syncMaxRecipients: number;
    emissionRetentionDays: number;
    maxPerEvent: number;
    recipientSpecsMax: number;
    queueCron: string;
    /** id M2M -> source/prefijo de eventos. */
    sourceAliases: ReadonlyMap<string, string>;
    seedDefaults: boolean;
  };
  actionUrlAllowedHosts: string[];
  announcements: { maxDailyCap: number; defaultDailyCap: number; timezone: string };
  storage: {
    driver: 'none' | 'local' | 's3';
    local: { dir: string; secret?: string; publicBaseUrl?: string };
    s3: {
      endpoint?: string;
      region: string;
      bucket?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      forcePathStyle: boolean;
    };
    image: {
      maxBytes: number;
      allowedTypes: string[];
      uploadUrlTtlSeconds: number;
      urlTtlSeconds: number;
    };
  };
  devices: { retentionDays: number; maxPerUser: number; pepper: string; alertFirstLogin: boolean };
  smsStatus: {
    pollEnabled: boolean;
    pollCron: string;
    maxAgeMs: number;
    minIntervalMs: number;
    http: { url?: string; path: string; delivered: string[]; failed: string[] };
  };
}

type Env = z.infer<typeof schema>;

function parseCsvColumns(raw: string): MessagingConfig['csv']['columns'] {
  const columns = { user: 'userId', tenant: 'tenant', group: 'group', unit: 'unit' };
  for (const part of raw.split(',').filter(Boolean)) {
    const [logical, header] = part.split('=').map((p) => p.trim());
    if (!logical || !header || !(logical in columns)) {
      throw new ConfigError(
        'BROADCAST_CSV_COLUMNS debe tener el formato user=col,tenant=col,group=col,unit=col',
      );
    }
    columns[logical as keyof typeof columns] = header;
  }
  return columns;
}

function parseHeaders(raw: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
    }
  } catch {
    // cae al error común
  }
  throw new ConfigError('RECIPIENT_HTTP_HEADERS debe ser un objeto JSON');
}

function parseAliases(raw: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const part of raw.split(',').filter((p) => p.trim())) {
    const [id, source] = part.split('=').map((p) => p.trim());
    if (!id || !source || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(source)) {
      throw new ConfigError(
        'EVENT_SOURCE_ALIASES debe tener el formato idM2M=prefijo[,idM2M=prefijo]',
      );
    }
    map.set(id, source);
  }
  return map;
}

function assertStorage(e: Env, isProduction: boolean): void {
  if (e.STORAGE_DRIVER === 's3' && !(e.S3_BUCKET && e.S3_ACCESS_KEY_ID && e.S3_SECRET_ACCESS_KEY)) {
    throw new ConfigError(
      'STORAGE_DRIVER=s3 requiere S3_BUCKET, S3_ACCESS_KEY_ID y S3_SECRET_ACCESS_KEY',
    );
  }
  if (e.STORAGE_DRIVER === 'local' && !e.STORAGE_LOCAL_SECRET) {
    throw new ConfigError('STORAGE_DRIVER=local requiere STORAGE_LOCAL_SECRET (16+ caracteres)');
  }
  if (e.STORAGE_DRIVER === 'local' && isProduction) {
    throw new ConfigError(
      'STORAGE_DRIVER=local es sólo para desarrollo: en production usar s3 (S3/MinIO)',
    );
  }
}

function buildStorage(e: Env): MessagingConfig['storage'] {
  return {
    driver: e.STORAGE_DRIVER,
    local: {
      dir: e.STORAGE_LOCAL_DIR,
      ...(e.STORAGE_LOCAL_SECRET ? { secret: e.STORAGE_LOCAL_SECRET } : {}),
      ...(e.STORAGE_PUBLIC_BASE_URL ? { publicBaseUrl: e.STORAGE_PUBLIC_BASE_URL } : {}),
    },
    s3: {
      ...(e.S3_ENDPOINT ? { endpoint: e.S3_ENDPOINT } : {}),
      region: e.S3_REGION,
      ...(e.S3_BUCKET ? { bucket: e.S3_BUCKET } : {}),
      ...(e.S3_ACCESS_KEY_ID ? { accessKeyId: e.S3_ACCESS_KEY_ID } : {}),
      ...(e.S3_SECRET_ACCESS_KEY ? { secretAccessKey: e.S3_SECRET_ACCESS_KEY } : {}),
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
    },
    image: {
      maxBytes: e.IMAGE_MAX_BYTES,
      allowedTypes: e.IMAGE_ALLOWED_TYPES,
      uploadUrlTtlSeconds: e.IMAGE_UPLOAD_URL_TTL_SECONDS,
      urlTtlSeconds: e.IMAGE_URL_TTL_SECONDS,
    },
  };
}

function buildSmsStatus(e: Env): MessagingConfig['smsStatus'] {
  return {
    pollEnabled: e.SMS_STATUS_POLL_ENABLED,
    pollCron: e.SMS_STATUS_POLL_CRON,
    maxAgeMs: e.SMS_STATUS_MAX_AGE_HOURS * 3_600_000,
    minIntervalMs: e.SMS_STATUS_MIN_INTERVAL_SECONDS * 1000,
    http: {
      ...(e.SMS_HTTP_STATUS_URL ? { url: e.SMS_HTTP_STATUS_URL } : {}),
      path: e.SMS_HTTP_STATUS_PATH,
      delivered: e.SMS_HTTP_STATUS_DELIVERED,
      failed: e.SMS_HTTP_STATUS_FAILED,
    },
  };
}

function assertValues(e: Env): void {
  if (e.RECIPIENT_RESOLVER === 'http' && !e.RECIPIENT_HTTP_URL) {
    throw new ConfigError('RECIPIENT_RESOLVER=http requiere RECIPIENT_HTTP_URL');
  }
  if (e.ANNOUNCEMENT_DEFAULT_DAILY_CAP > e.ANNOUNCEMENT_MAX_DAILY_CAP) {
    throw new ConfigError(
      'ANNOUNCEMENT_DEFAULT_DAILY_CAP no puede superar ANNOUNCEMENT_MAX_DAILY_CAP',
    );
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: e.ANNOUNCEMENT_TIMEZONE });
  } catch {
    throw new ConfigError('ANNOUNCEMENT_TIMEZONE no es una zona horaria IANA válida');
  }
}

/** Valida las variables de mensajería avanzada y devuelve su configuración tipada. */
export function loadMessagingConfig(
  env: Record<string, string | undefined>,
  isProduction: boolean,
): MessagingConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new ConfigError(`Configuración inválida:\n- ${issues.join('\n- ')}`);
  }
  const e = parsed.data;
  assertValues(e);
  assertStorage(e, isProduction);
  return {
    recipients: {
      resolver: e.RECIPIENT_RESOLVER,
      http: {
        ...(e.RECIPIENT_HTTP_URL ? { url: e.RECIPIENT_HTTP_URL } : {}),
        headers: parseHeaders(e.RECIPIENT_HTTP_HEADERS),
        timeoutMs: e.RECIPIENT_HTTP_TIMEOUT_MS,
      },
      max: e.RECIPIENT_MAX,
    },
    csv: { maxRows: e.BROADCAST_CSV_MAX_ROWS, columns: parseCsvColumns(e.BROADCAST_CSV_COLUMNS) },
    scheduler: {
      enabled: e.BROADCAST_SCHEDULER_ENABLED,
      cron: e.BROADCAST_SCHEDULER_CRON,
      stuckMs: e.BROADCAST_STUCK_MINUTES * 60_000,
    },
    rules: {
      enabled: e.RULES_ENGINE_ENABLED,
      contextMaxBytes: e.EVENT_CONTEXT_MAX_BYTES,
      syncMaxRecipients: e.EVENT_SYNC_MAX_RECIPIENTS,
      emissionRetentionDays: e.EVENT_EMISSION_RETENTION_DAYS,
      maxPerEvent: e.RULES_MAX_PER_EVENT,
      recipientSpecsMax: e.RULE_RECIPIENT_SPECS_MAX,
      queueCron: e.EVENT_QUEUE_CRON,
      sourceAliases: parseAliases(e.EVENT_SOURCE_ALIASES),
      seedDefaults: e.SEED_DEFAULT_RULES,
    },
    actionUrlAllowedHosts: e.ACTION_URL_ALLOWED_HOSTS.map((h) => h.toLowerCase()),
    announcements: {
      maxDailyCap: e.ANNOUNCEMENT_MAX_DAILY_CAP,
      defaultDailyCap: e.ANNOUNCEMENT_DEFAULT_DAILY_CAP,
      timezone: e.ANNOUNCEMENT_TIMEZONE,
    },
    storage: buildStorage(e),
    devices: {
      retentionDays: e.DEVICE_RETENTION_DAYS,
      maxPerUser: e.DEVICE_MAX_PER_USER,
      pepper: e.DEVICE_FINGERPRINT_PEPPER ?? '',
      alertFirstLogin: e.DEVICE_ALERT_FIRST_LOGIN,
    },
    smsStatus: buildSmsStatus(e),
  };
}
