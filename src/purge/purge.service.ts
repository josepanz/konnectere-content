import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';
import { MessagingRepository } from '../repository/messaging.repository.js';

/** Id fijo del advisory lock de Postgres (evita que dos réplicas purguen a la vez). */
export const PURGE_LOCK_ID = 7_340_112;
const JOB_NAME = 'content-purge';

export interface PurgeReport {
  ran: boolean;
  expiredContent: number;
  readNotifications: number;
  devices: number;
  /** Emisiones de eventos terminadas más viejas que `EVENT_EMISSION_RETENTION_DAYS`. */
  emissions: number;
  /** Ventanas de throttle vencidas. */
  throttles: number;
}

@Injectable()
export class PurgeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PurgeService.name);

  constructor(
    private readonly repo: ContentRepository,
    private readonly messaging: MessagingRepository,
    private readonly scheduler: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.purge.enabled) return;
    const job = new CronJob(this.config.purge.cron, () => {
      this.run().catch((error: unknown) =>
        this.logger.error(`Purga fallida: ${error instanceof Error ? error.message : error}`),
      );
    });
    this.scheduler.addCronJob(JOB_NAME, job);
    job.start();
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('cron', JOB_NAME)) this.scheduler.deleteCronJob(JOB_NAME);
  }

  /**
   * Borra el contenido AUDIT vencido y las notificaciones leídas viejas, bajo advisory lock:
   * si otra réplica ya está purgando devuelve `ran: false` sin hacer nada.
   */
  async run(now: Date = new Date()): Promise<PurgeReport> {
    const report: PurgeReport = {
      ran: false,
      expiredContent: 0,
      readNotifications: 0,
      devices: 0,
      emissions: 0,
      throttles: 0,
    };
    report.ran = await this.repo.tryWithAdvisoryLock(PURGE_LOCK_ID, async () => {
      report.expiredContent = await this.repo.purgeExpiredContent(now);
      const cutoff = new Date(
        now.getTime() - this.config.notifications.readRetentionDays * 86_400_000,
      );
      report.readNotifications = await this.repo.purgeReadNotifications(cutoff);
      report.devices = await this.messaging.purgeDevices(
        new Date(now.getTime() - this.config.messaging.devices.retentionDays * 86_400_000),
      );
      report.emissions = await this.messaging.purgeEmissions(
        new Date(now.getTime() - this.config.messaging.rules.emissionRetentionDays * 86_400_000),
      );
      report.throttles = await this.messaging.purgeThrottles(now);
    });
    if (report.ran) {
      this.logger.log(
        `Purga: ${report.expiredContent} contenido(s) AUDIT vencido(s), ${report.readNotifications} notificación(es) leída(s), ${report.devices} dispositivo(s) vencido(s), ${report.emissions} emisión(es) de eventos, ${report.throttles} ventana(s) de throttle`,
      );
    }
    return report;
  }
}
