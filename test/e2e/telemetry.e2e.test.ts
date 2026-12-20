import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { activeTelemetry, TelemetryService } from '@konnectere/bff-kit';
import { createApp, GLOBAL_PREFIX } from '../../src/app.js';
import { LocalPubSub } from '../../src/notifications/stream.hub.js';
import { MemoryMessagingRepository } from '../support/memory.messaging.js';
import { MemoryContentRepository } from '../support/memory.repository.js';
import { fakeRedis } from '../support/app.js';
import { testEnv } from '../support/env.js';

// Puerto 9 (discard) en loopback: el exporter nunca llega a una red real; lo que no pueda exportar se descarta al apagar.
const OTEL_ON = {
  OTEL_ENABLED: 'true',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
  OTEL_SERVICE_VERSION: '0.0.0-test',
};
const opts = (extra: Record<string, string> = {}) => ({
  env: testEnv(extra),
  redis: fakeRedis([]),
  repository: new MemoryContentRepository(),
  messagingRepository: new MemoryMessagingRepository(),
  pubsub: new LocalPubSub(),
});

describe('TelemetryModule (OpenTelemetry opcional)', () => {
  let app: NestExpressApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('apagado por defecto: la app arranca igual y no carga el SDK', async () => {
    app = await createApp(opts());
    await app.init();
    expect(app.get(TelemetryService).enabled).toBe(false);
    expect(activeTelemetry()).toBeUndefined();
    expect((await request(app.getHttpServer()).get(`/${GLOBAL_PREFIX}/health`)).status).toBe(200);
  });

  it('encendido desde el env de la app (no process.env): arranca el SDK y lo apaga con close()', async () => {
    expect(process.env.OTEL_ENABLED).toBeUndefined();
    app = await createApp(opts(OTEL_ON));
    await app.init();
    const telemetry = app.get(TelemetryService);
    expect(telemetry.enabled).toBe(true);
    expect(telemetry.config).toMatchObject({
      serviceName: 'content',
      serviceVersion: '0.0.0-test',
      endpoint: 'http://127.0.0.1:9',
    });
    expect(activeTelemetry()).toBeDefined();
    const res = await request(app.getHttpServer()).get(`/${GLOBAL_PREFIX}/health`);
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();

    await app.close();
    app = undefined;
    expect(activeTelemetry()).toBeUndefined();
  });
});
