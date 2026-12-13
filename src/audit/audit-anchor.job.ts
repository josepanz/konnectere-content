import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DATA_AUDIT_CONFIG, DataAuditService, type DataAuditConfig } from '@konnectere/bff-kit';

export const AUDIT_ANCHOR_INTERVAL_DEFAULT_MS = 3_600_000;

/** `DATA_AUDIT_ANCHOR_INTERVAL_MS`: milisegundos entre anclas; `0` lo desactiva; vacío = cada hora. */
export function anchorIntervalFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.DATA_AUDIT_ANCHOR_INTERVAL_MS?.trim();
  if (!raw) return AUDIT_ANCHOR_INTERVAL_DEFAULT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`DATA_AUDIT_ANCHOR_INTERVAL_MS inválida: ${raw}`);
  }
  return value;
}

export const AUDIT_ANCHOR_INTERVAL = Symbol('AUDIT_ANCHOR_INTERVAL');

/**
 * Job periódico del ancla global de la cadena de auditoría (`fn_knx_data_audit_anchor`). Detecta el borrado de filas
 * del log que las cadenas por registro no ven. Es seguro con varias réplicas (la función toma un lock consultivo) y
 * nunca tumba la app: un fallo se registra y se reintenta en el siguiente ciclo.
 */
@Injectable()
export class AuditAnchorJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditAnchorJob.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly service: DataAuditService,
    @Inject(DATA_AUDIT_CONFIG) private readonly config: DataAuditConfig,
    @Inject(AUDIT_ANCHOR_INTERVAL) private readonly intervalMs: number,
  ) {}

  onModuleInit(): void {
    if (!this.config.enabled || this.intervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Una pasada (también la usan los tests). Devuelve `true` si creó un ancla. */
  async tick(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const anchor = await this.service.anchor();
      if (anchor) this.logger.log(`Ancla de auditoría #${anchor.id} (${anchor.rows} filas)`);
      return anchor !== null;
    } catch (error) {
      this.logger.warn(
        `No se pudo crear el ancla de auditoría: ${error instanceof Error ? error.message : 'error'}`,
      );
      return false;
    } finally {
      this.running = false;
    }
  }
}
