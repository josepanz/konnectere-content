import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/app-config.js';
import { testEnv } from '../../test/support/env.js';
import { DisabledImageStorage, IMAGE_KEY } from './image-storage.js';
import { ImageService } from './image.service.js';
import { LocalImageStorage } from './local-storage.js';
import { presignQuery, S3ImageStorage } from './s3-storage.js';

const dir = mkdtempSync(join(tmpdir(), 'knx-storage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('SigV4 (S3/MinIO)', () => {
  it('reproduce el vector de la documentación de AWS (GET presignado)', () => {
    const query = presignQuery({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      expiresSeconds: 86_400,
      now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(query).toContain(
      'X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
    expect(query).toContain(
      'X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request',
    );
  });

  const s3 = (forcePathStyle: boolean, fetchImpl?: typeof fetch) =>
    new S3ImageStorage(
      {
        endpoint: 'http://minio.example.test:9000',
        region: 'us-east-1',
        bucket: 'media',
        accessKeyId: 'AK',
        secretAccessKey: 'SK',
        forcePathStyle,
      },
      fetchImpl as never,
    );

  it('path-style y virtual-hosted; la subida ata tipo y tamaño en la firma', async () => {
    const up = await s3(true).signUpload({
      key: 'images/x.png',
      contentType: 'image/png',
      size: 1234,
      ttlSeconds: 300,
      now: new Date('2026-12-13T00:00:00Z'),
    });
    expect(up.url.startsWith('http://minio.example.test:9000/media/images/x.png?')).toBe(true);
    expect(up.url).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost');
    expect(up.url).toContain('X-Amz-Expires=300');
    expect(up.headers).toEqual({ 'Content-Type': 'image/png' });
    const virtual = await s3(false).signDownload('images/x.png', 60, new Date());
    expect(virtual.startsWith('http://media.minio.example.test:9000/images/x.png?')).toBe(true);
    const other = await s3(true).signUpload({
      key: 'images/x.png',
      contentType: 'image/png',
      size: 9999,
      ttlSeconds: 300,
      now: new Date('2026-12-13T00:00:00Z'),
    });
    expect(other.url).not.toBe(up.url);
  });

  it('head: 404 -> null; 200 -> tamaño y tipo; otro error lanza', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { 'content-length': '10', 'content-type': 'image/png' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    const storage = s3(true, fetchImpl as unknown as typeof fetch);
    expect(await storage.head('images/x.png')).toBeNull();
    expect(await storage.head('images/x.png')).toEqual({ size: 10, contentType: 'image/png' });
    await expect(storage.head('images/x.png')).rejects.toThrow(/HTTP 500/);
  });
});

describe('LocalImageStorage', () => {
  const local = new LocalImageStorage({ dir, secret: 's'.repeat(32) });
  it('firma y verifica; la firma ata método, tipo y tamaño y vence', async () => {
    const now = new Date();
    const up = await local.signUpload({
      key: 'images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png',
      contentType: 'image/png',
      size: 5,
      ttlSeconds: 60,
      now,
    });
    const q = new URL(up.url, 'http://x').searchParams;
    const parts = {
      method: 'PUT' as const,
      name: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png',
      exp: Number(q.get('exp')),
      ct: 'image/png',
      len: 5,
    };
    expect(local.verify(parts, q.get('sig') ?? '')).toBe(true);
    expect(local.verify({ ...parts, len: 6 }, q.get('sig') ?? '')).toBe(false);
    expect(local.verify({ ...parts, method: 'GET' }, q.get('sig') ?? '')).toBe(false);
    expect(local.verify({ ...parts, exp: 1 }, q.get('sig') ?? '')).toBe(false);
    expect(await local.head('images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png')).toBeNull();
  });
});

describe('ImageService', () => {
  const cfg = loadConfig(testEnv({ IMAGE_MAX_BYTES: '1000' }));
  const local = new LocalImageStorage({ dir, secret: 's'.repeat(32) });
  const service = new ImageService(local, cfg);

  it('emite claves válidas y valida tipo y tamaño', async () => {
    const ticket = await service.createUpload('image/png', 500);
    expect(ticket.key).toMatch(IMAGE_KEY);
    expect(ticket.maxBytes).toBe(1000);
    await expect(service.createUpload('image/svg+xml', 10)).rejects.toThrow(/Tipo de imagen/);
    await expect(service.createUpload('application/pdf', 10)).rejects.toThrow(/Tipo de imagen/);
    await expect(service.createUpload('image/png', 1001)).rejects.toThrow(/Tamaño/);
    await expect(service.createUpload('image/png', 0)).rejects.toThrow(/Tamaño/);
  });
  it('rechaza claves ajenas o con recorrido de rutas y objetos no subidos', async () => {
    await expect(service.assertUploaded('../etc/passwd')).rejects.toThrow(/inválida/);
    await expect(service.assertUploaded('images/../x.png')).rejects.toThrow(/inválida/);
    await expect(
      service.assertUploaded('images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png'),
    ).rejects.toThrow(/no fue subida/);
  });
  it('urlFor devuelve una URL firmada y undefined sin imagen o sin storage', async () => {
    expect(await service.urlFor(null)).toBeUndefined();
    expect(await service.urlFor('basura')).toBeUndefined();
    const url = await service.urlFor('images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png');
    expect(url).toMatch(/storage\/local\/.*\?exp=\d+&sig=/);
    const off = new ImageService(new DisabledImageStorage(), cfg);
    expect(await off.urlFor('images/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png')).toBeUndefined();
    await expect(off.createUpload('image/png', 10)).rejects.toThrow(/no configurado/);
  });
});
