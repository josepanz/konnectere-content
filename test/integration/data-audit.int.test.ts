import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaContentRepository } from '../../src/repository/prisma-content.repository.js';
import { PrismaMessagingRepository } from '../../src/repository/prisma-messaging.repository.js';
import {
  CSRF,
  SID_ADMIN,
  SID_VIEWER,
  cookie,
  createTestApp,
  type TestApp,
} from '../support/app.js';
import { OTHER_API_KEY, TEST_ORIGIN } from '../support/env.js';

// Auditoría de datos contra Prisma 7 y Postgres reales (workflow Integration: Postgres 18 con las migraciones
// aplicadas). Valida `auditPrisma` con los repositorios, el trigger, los endpoints M2M y PERMISSION_DENIED por
// outbox. En CI (`CI=true`) no se saltea: sin TEST_DATABASE_URL falla.
const url = process.env.TEST_DATABASE_URL ?? '';
const enabled = url !== '' || Boolean(process.env.CI);
const P = '/api/content/v1';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';

interface LogRow {
  operation: 'I' | 'U' | 'D';
  aud_version: number;
  changed_columns: string[];
  actor: string;
  reason: string | null;
  trace_id: string | null;
  ip: string | null;
  user_agent: string | null;
  source: string | null;
}

describe.skipIf(!enabled)('auditoría de datos de content (Prisma 7 y Postgres reales)', () => {
  it('TEST_DATABASE_URL está definida', () => {
    expect(url).not.toBe('');
  });

  if (url === '') return;
  const tag = randomUUID().slice(0, 8);
  const repo = new PrismaContentRepository(url);
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({
      repository: repo,
      messagingRepository: new PrismaMessagingRepository(repo.prisma),
      extraEnv: {
        DATABASE_URL: url,
        DATA_AUDIT_ENABLED: 'true',
        AUDIT_SOURCE_ID: 'content',
        DATA_AUDIT_ANCHOR_INTERVAL_MS: '0',
        AUDIT_EVENTS_ENABLED: 'true',
        AUDIT_EVENTS_INGEST_URL: 'http://admin-bff.test/api/admin/v1/internal/audit-events',
        AUDIT_EVENTS_API_KEY: 'k',
        // Sin despacho automático: el evento se inspecciona en el outbox.
        AUDIT_EVENTS_INTERVAL_MS: '3600000',
      },
    });
  });
  afterAll(async () => {
    await t.app.close();
  });

  const http = () => request(t.app.getHttpServer());
  const admin = (method: 'post' | 'put', path: string) => {
    const agent = http();
    return agent[method](`${P}${path}`)
      .set('Cookie', cookie(SID_ADMIN))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .set('User-Agent', UA);
  };
  const log = (table: string, recordId: string) =>
    repo.prisma.$queryRawUnsafe<LogRow[]>(
      `SELECT operation, aud_version, changed_columns, actor, reason, trace_id, ip, user_agent, source
         FROM data_audit_log l WHERE table_name = $1 AND record_id = $2 ORDER BY l.seq`,
      table,
      recordId,
    );

  it('crear y actualizar un layout por HTTP deja actor, motivo, traza, IP y user-agent', async () => {
    const created = await admin('post', '/admin/layouts')
      .set('X-Request-Id', `trace-${tag}-create`)
      .set('X-Change-Reason', 'alta de marca')
      .send({ brandId: `brand-${tag}`, name: 'Marca', primaryColor: '#112233' })
      .expect(201);
    const id = created.body.id as string;
    await admin('put', `/admin/layouts/${id}`)
      .set('X-Request-Id', `trace-${tag}-update`)
      .set('X-Change-Reason', 'nuevo pie')
      .send({ footerHtml: 'pie', version: created.body.version })
      .expect(200);

    const rows = await log('layout', id);
    expect(rows.map((r) => [r.operation, r.aud_version])).toEqual([
      ['I', 1],
      ['U', 2],
    ]);
    expect(rows[0]).toMatchObject({
      actor: 'user:admin-1',
      reason: 'alta de marca',
      trace_id: `trace-${tag}-create`,
      user_agent: 'Chrome / Windows',
      source: 'http',
    });
    expect(rows[0]?.ip).toMatch(/\.x$|::$/);
    expect(rows[1]).toMatchObject({ reason: 'nuevo pie', trace_id: `trace-${tag}-update` });
    expect(rows[1]?.changed_columns).toContain('footerHtml');

    // Endpoints internos M2M (clave de otro servicio del ecosistema, id `admin`).
    const base = `${P}/internal/data-audit`;
    await http().get(base).expect(401);
    const list = await http()
      .get(base)
      .query({ table: 'layout', recordId: id })
      .set('X-Api-Key', OTHER_API_KEY)
      .expect(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0]).toMatchObject({ source: 'content', table: 'layout' });
    const verify = await http()
      .post(`${base}/verify`)
      .set('X-Api-Key', OTHER_API_KEY)
      .send({ table: 'layout', recordId: id })
      .expect(201);
    expect(verify.body).toMatchObject({ ok: true, scope: 'record' });
  });

  it('los jobs sin request quedan como system:konnectere-content', async () => {
    const layout = await repo.createLayout({
      brandId: `job-${tag}`,
      name: 'Job',
      headerHtml: '',
      footerHtml: '',
      primaryColor: '#111111',
      backgroundColor: '#ffffff',
      textColor: '#000000',
    });
    const rows = await log('layout', layout?.id as string);
    expect(rows[0]?.actor).toBe('system:konnectere-content');
  });

  it('PERMISSION_DENIED: un 403 deja el evento en el outbox sin cambiar la respuesta', async () => {
    await http()
      .post(`${P}/admin/layouts`)
      .set('Cookie', cookie(SID_VIEWER))
      .set('X-CSRF-Token', CSRF)
      .set('Origin', TEST_ORIGIN)
      .set('X-Request-Id', `trace-${tag}-denied`)
      .send({ brandId: `x-${tag}`, name: 'X' })
      .expect(403);
    type Row = { payload: { code: string; outcome: string; actor: string; traceId?: string } };
    let rows: Row[] = [];
    for (let i = 0; i < 20 && rows.length === 0; i += 1) {
      rows = await repo.prisma.$queryRawUnsafe<Row[]>(
        `SELECT payload FROM audit_event_outbox WHERE payload->>'traceId' = $1`,
        `trace-${tag}-denied`,
      );
      if (rows.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(rows[0]?.payload).toMatchObject({
      code: 'PERMISSION_DENIED',
      outcome: 'denied',
      actor: 'user:viewer-1',
    });
  });
});
