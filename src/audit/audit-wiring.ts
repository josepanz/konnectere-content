import type { DynamicModule, Provider } from '@nestjs/common';
import {
  DataAuditModule,
  dataAuditConfigFromEnv,
  type TransactionalClient,
} from '@konnectere/bff-kit';
import type { ContentRepository } from '../repository/content.repository.js';
import { PrismaBase } from '../repository/prisma-base.js';
import {
  AUDIT_ANCHOR_INTERVAL,
  AuditAnchorJob,
  anchorIntervalFromEnv,
} from './audit-anchor.job.js';

/** Cliente de auditoría cuando el repositorio no es Prisma (tests en memoria): usarlo falla con un mensaje claro. */
const unavailableClient: TransactionalClient = {
  $queryRawUnsafe: () => Promise.reject(new Error('La auditoría de datos requiere Prisma')),
  $transaction: () => Promise.reject(new Error('La auditoría de datos requiere Prisma')),
};

/**
 * Cableado de la auditoría: reutiliza el cliente de Prisma (ya extendido con `auditPrisma` en `PrismaBase`) del
 * repositorio. Todo es opcional por DATA_AUDIT_* / AUDIT_EVENTS_*: apagado no monta interceptor, endpoints, relay
 * ni despachador.
 */
export function auditWiring(
  env: Record<string, string | undefined>,
  repository: ContentRepository,
): { imports: DynamicModule[]; providers: Provider[] } {
  const client = repository instanceof PrismaBase ? repository.prisma : unavailableClient;
  return {
    imports: [DataAuditModule.forRoot({ client, config: dataAuditConfigFromEnv(env) })],
    providers: [
      { provide: AUDIT_ANCHOR_INTERVAL, useValue: anchorIntervalFromEnv(env) },
      AuditAnchorJob,
    ],
  };
}
