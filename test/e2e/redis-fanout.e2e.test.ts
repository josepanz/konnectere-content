import { describe, expect, it } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { RedisPubSub } from '../../src/notifications/stream.hub.js';
import { API_KEY } from '../support/env.js';
import { MemoryContentRepository } from '../support/memory.repository.js';
import { SID, cookie, createTestApp } from '../support/app.js';

// Requiere un Redis real: TEST_REDIS_URL=redis://localhost:6379 pnpm test:e2e
const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!redisUrl)('fan-out del SSE entre réplicas (Redis pub/sub real)', () => {
  it('una notificación creada en la réplica A llega por el stream abierto en la réplica B', async () => {
    const repo = new MemoryContentRepository();
    const a = await createTestApp({
      repository: repo,
      pubsub: RedisPubSub.fromUrl(redisUrl as string),
    });
    const b = await createTestApp({
      repository: repo,
      pubsub: RedisPubSub.fromUrl(redisUrl as string),
    });
    try {
      await b.app.listen(0);
      const { port } = b.app.getHttpServer().address() as AddressInfo;
      let received = '';
      const req = http.get(
        { port, path: '/api/content/v1/notifications/me/stream', headers: { Cookie: cookie(SID) } },
        (res) => {
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            received += chunk;
          });
        },
      );
      req.on('error', () => undefined);
      for (let i = 0; i < 50 && !received.includes('unread-count'); i += 1) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const created = await request(a.app.getHttpServer())
        .post('/api/content/v1/internal/messages')
        .set('X-Api-Key', API_KEY)
        .set('Idempotency-Key', 'idem-fanout-aaaa')
        .send({ channel: 'inbox', userIds: ['user-1'], subject: 'Entre réplicas', text: 'ok' });
      expect(created.status).toBe(201);
      for (let i = 0; i < 50 && !received.includes('Entre réplicas'); i += 1) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(received).toContain('event: notification.created');
      expect(received).toContain('Entre réplicas');
      req.destroy();
    } finally {
      await a.app.close();
      await b.app.close();
    }
  });
});
