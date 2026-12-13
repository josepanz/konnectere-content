import { describe, expect, it } from 'vitest';
import { testEnv } from '../../test/support/env.js';
import { ConfigError, loadConfig } from './app-config.js';

const messaging = (extra: Record<string, string> = {}) => loadConfig(testEnv(extra)).messaging;

describe('configuración de mensajería avanzada', () => {
  it('defaults', () => {
    const m = messaging();
    expect(m.recipients).toMatchObject({ resolver: 'claims', max: 100_000 });
    expect(m.csv).toEqual({
      maxRows: 5000,
      columns: { user: 'userId', tenant: 'tenant', group: 'group', unit: 'unit' },
    });
    expect(m.announcements).toEqual({ maxDailyCap: 5, defaultDailyCap: 1, timezone: 'UTC' });
    expect(m.storage.driver).toBe('none');
    expect(m.storage.image).toMatchObject({
      maxBytes: 2_097_152,
      allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    });
    expect(m.scheduler).toMatchObject({ enabled: true, cron: '* * * * *' });
    expect(m.devices).toMatchObject({ retentionDays: 180, alertFirstLogin: false });
    expect(m.actionUrlAllowedHosts).toEqual([]);
  });

  it('columnas del CSV, límite y hosts permitidos configurables', () => {
    const m = messaging({
      BROADCAST_CSV_COLUMNS: 'user=email,unit=sucursal',
      BROADCAST_CSV_MAX_ROWS: '100',
      ACTION_URL_ALLOWED_HOSTS: 'App.Example.test, otro.example.test',
    });
    expect(m.csv.columns).toEqual({
      user: 'email',
      tenant: 'tenant',
      group: 'group',
      unit: 'sucursal',
    });
    expect(m.csv.maxRows).toBe(100);
    expect(m.actionUrlAllowedHosts).toEqual(['app.example.test', 'otro.example.test']);
  });

  it.each([
    [{ BROADCAST_CSV_COLUMNS: 'foo=bar' }, /BROADCAST_CSV_COLUMNS/],
    [{ RECIPIENT_RESOLVER: 'http' }, /RECIPIENT_HTTP_URL/],
    [{ RECIPIENT_HTTP_HEADERS: '[]' }, /objeto JSON/],
    [{ ANNOUNCEMENT_TIMEZONE: 'Mars/Olympus' }, /zona horaria/],
    [{ ANNOUNCEMENT_DEFAULT_DAILY_CAP: '6' }, /DEFAULT_DAILY_CAP/],
    [{ STORAGE_DRIVER: 's3' }, /S3_BUCKET/],
    [{ STORAGE_DRIVER: 'local' }, /STORAGE_LOCAL_SECRET/],
    [{ IMAGE_MAX_BYTES: '0' }, /IMAGE_MAX_BYTES/],
  ])('rechaza %j', (env, message) => {
    expect(() => messaging(env)).toThrow(ConfigError);
    expect(() => messaging(env)).toThrow(message);
  });

  it('el storage local no se admite en production; s3 sí', () => {
    const prod = { NODE_ENV: 'production', ALLOW_LOG_PROVIDERS: 'true' };
    expect(() =>
      messaging({ ...prod, STORAGE_DRIVER: 'local', STORAGE_LOCAL_SECRET: 'x'.repeat(16) }),
    ).toThrow(/sólo para desarrollo/);
    expect(
      messaging({
        ...prod,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'b',
        S3_ACCESS_KEY_ID: 'a',
        S3_SECRET_ACCESS_KEY: 's',
      }).storage.driver,
    ).toBe('s3');
  });
});
