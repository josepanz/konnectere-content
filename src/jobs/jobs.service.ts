import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { BROADCAST_LOCK_ID, BroadcastService } from '../broadcasts/broadcast.service.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';
import { EMISSION_LOCK_ID, EmissionService } from '../rules/emission.service.js';
import { SmsStatusService } from './sms-status.service.js';

const BROADCAST_JOB = 'content-broadcasts';
const SMS_JOB = 'content-sms-status';
const EVENTS_JOB = 'content-event-queue';

/**
 * Tareas periódicas seguras entre réplicas: cada ejecución toma un advisory lock de Postgres
 * (`pg_try_advisory_xact_lock`); la réplica que no lo obtiene no hace nada. Además, el broadcast se reclama con un
 * UPDATE condicional (SCHEDULED -> SENDING), de modo que ni siquiera un lock caído duplica un envío.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);

  constructor(
    private readonly repo: ContentRepository,
    private readonly broadcasts: BroadcastService,
    private readonly sms: SmsStatusService,
    private readonly emissions: EmissionService,
    private readonly scheduler: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    const { scheduler, smsStatus } = this.config.messaging;
    if (scheduler.enabled) this.register(BROADCAST_JOB, scheduler.cron, () => this.runBroadcasts());
    if (smsStatus.pollEnabled) this.register(SMS_JOB, smsStatus.pollCron, () => this.sms.poll());
    const { rules } = this.config.messaging;
    if (rules.enabled && scheduler.enabled) {
      this.register(EVENTS_JOB, rules.queueCron, () => this.runEmissions());
    }
  }

  onModuleDestroy(): void {
    for (const name of [BROADCAST_JOB, SMS_JOB, EVENTS_JOB]) {
      if (this.scheduler.doesExist('cron', name)) this.scheduler.deleteCronJob(name);
    }
  }

  private register(name: string, cron: string, run: () => Promise<unknown>): void {
    const job = new CronJob(cron, () => {
      run().catch((error: unknown) =>
        this.logger.error(`${name} falló: ${error instanceof Error ? error.message : error}`),
      );
    });
    this.scheduler.addCronJob(name, job);
    job.start();
  }

  /** Envía los broadcasts vencidos bajo advisory lock. */
  async runBroadcasts(
    now = new Date(),
  ): Promise<{ ran: boolean; dispatched: number; requeued: number }> {
    const report = { ran: false, dispatched: 0, requeued: 0 };
    report.ran = await this.repo.tryWithAdvisoryLock(BROADCAST_LOCK_ID, async () => {
      const result = await this.broadcasts.runDue(now);
      report.dispatched = result.dispatched;
      report.requeued = result.requeued;
    });
    if (report.dispatched > 0 || report.requeued > 0) {
      this.logger.log(
        `Broadcasts: ${report.dispatched} enviado(s), ${report.requeued} reencolado(s)`,
      );
    }
    return report;
  }

  /** Procesa las emisiones de eventos en cola (volumen grande) bajo advisory lock. */
  async runEmissions(
    now = new Date(),
  ): Promise<{ ran: boolean; processed: number; requeued: number }> {
    const report = { ran: false, processed: 0, requeued: 0 };
    report.ran = await this.repo.tryWithAdvisoryLock(EMISSION_LOCK_ID, async () => {
      const result = await this.emissions.runQueue(now);
      report.processed = result.processed;
      report.requeued = result.requeued;
    });
    if (report.processed > 0 || report.requeued > 0) {
      this.logger.log(
        `Eventos: ${report.processed} procesado(s), ${report.requeued} reencolado(s)`,
      );
    }
    return report;
  }
}
