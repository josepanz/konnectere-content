import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { loadConfig } from '../../src/config/app-config.js';
import { S3ImageStorage } from '../../src/storage/s3-storage.js';
import { CSRF, TEST_ORIGIN, cookie, createTestApp, session, type TestApp } from '../support/app.js';
import { testEnv } from '../support/env.js';

/**
 * Adaptador S3 contra un MinIO real (ADR de storage): upload-url -> PUT del objeto -> alta con imageKey (HEAD) ->
 * GET firmado. Se omite sin `TEST_S3_ENDPOINT`; el job `s3-minio` de ci.yml lo levanta como service container.
 *   TEST_S3_ENDPOINT=http://127.0.0.1:9000 TEST_S3_BUCKET=knx-images TEST_S3_ACCESS_KEY=... TEST_S3_SECRET_KEY=... \
 *     pnpm exec vitest run --project e2e test/e2e/minio.e2e.test.ts
 */
const endpoint = process.env.TEST_S3_ENDPOINT;
const P = '/api/content/v1';
const ADMIN = 'sid-admin-aaaaaaaaaaaa';
const ANA = 'sid-ana-aaaaaaaaaaaaaa';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe.skipIf(!endpoint)('almacenamiento S3 contra MinIO real', () => {
  let ctx: TestApp | undefined;
  afterAll(async () => {
    await ctx?.app.close();
  });

  async function boot(): Promise<TestApp> {
    const env = {
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: endpoint as string,
      S3_BUCKET: process.env.TEST_S3_BUCKET ?? 'knx-images',
      S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY ?? 'minioadmin',
      S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_KEY ?? 'minioadmin',
      S3_FORCE_PATH_STYLE: 'true',
    };
    const storage = new S3ImageStorage(loadConfig(testEnv(env)).messaging.storage.s3);
    ctx = await createTestApp({
      extraEnv: env,
      imageStorage: storage,
      sessions: [
        session(ADMIN, 'admin-1', ['content:broadcasts.read', 'content:broadcasts.write']),
        session(ANA, 'ana', []),
      ],
    });
    await ctx.repo.touchUser('ana', []);
    return ctx;
  }

  it('upload-url, PUT del objeto, adjuntar y GET firmado', async () => {
    const t = await boot();
    const http = () => request(t.app.getHttpServer());
    const admin = (r: request.Test) =>
      r.set('Cookie', cookie(ADMIN)).set('X-CSRF-Token', CSRF).set('Origin', TEST_ORIGIN);

    const issued = await admin(http().post(`${P}/admin/images/upload-url`)).send({
      contentType: 'image/png',
      size: PNG.length,
    });
    expect(issued.status).toBe(200);
    const ticket = issued.body as {
      key: string;
      uploadUrl: string;
      headers: Record<string, string>;
    };
    expect(ticket.uploadUrl.startsWith(endpoint as string)).toBe(true);

    // Antes de subir el objeto, adjuntarlo se rechaza (HEAD 404).
    const body = { title: 'Con imagen', body: 'B', target: { type: 'ALL' }, imageKey: ticket.key };
    expect((await admin(http().post(`${P}/admin/broadcasts`)).send(body)).status).toBe(422);

    // Tipo distinto del firmado: MinIO rechaza la firma.
    const wrongType = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: PNG,
    });
    expect(wrongType.status).toBe(403);

    const put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      headers: ticket.headers,
      body: PNG,
    });
    expect(put.status).toBe(200);

    expect((await admin(http().post(`${P}/admin/broadcasts`)).send(body)).status).toBe(201);
    const list = await http().get(`${P}/notifications/me`).set('Cookie', cookie(ANA));
    const item = list.body.items[0] as { imageUrl: string };
    expect(item).not.toHaveProperty('imageKey');

    const get = await fetch(item.imageUrl);
    expect(get.status).toBe(200);
    expect(get.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await get.arrayBuffer()).equals(PNG)).toBe(true);

    const tampered = item.imageUrl.replace(
      /Signature=(.)/,
      (_m, c: string) => `Signature=${c === 'f' ? '0' : 'f'}`,
    );
    expect((await fetch(tampered)).status).toBe(403);
  });
});
