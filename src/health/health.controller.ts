import { Controller, Get, Inject, Optional } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import { Public, REDIS_CLIENT } from '@konnectere/bff-kit';
import { ChannelRegistry } from '../channels/registry.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';

interface Pingable {
  ping(): Promise<unknown>;
}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref()),
  ]);

@ApiTags('health')
@Controller('health')
@Public()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly repo: ContentRepository,
    private readonly registry: ChannelRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Partial<Pingable>,
  ) {}

  @Get()
  @HealthCheck()
  @ApiOperation({ summary: 'Liveness' })
  live() {
    return this.health.check([]);
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness (Postgres, Redis y, opcional, SMTP)' })
  ready() {
    const checks: (() => Promise<HealthIndicatorResult>)[] = [
      () => this.probe('postgres', () => this.repo.ping()),
    ];
    if (this.redis && typeof this.redis.ping === 'function') {
      const redis = this.redis as Pingable;
      checks.push(() => this.probe('redis', () => redis.ping()));
    }
    if (this.config.email.healthVerify) {
      for (const provider of this.registry.email) {
        const verify = provider.verify?.bind(provider);
        if (verify) checks.push(() => this.probe(`email:${provider.id}`, verify));
      }
    }
    return this.health.check(checks);
  }

  private async probe(key: string, fn: () => Promise<unknown>): Promise<HealthIndicatorResult> {
    const indicator = this.indicators.check(key);
    try {
      await withTimeout(fn(), 3000);
      return indicator.up();
    } catch (error) {
      return indicator.down(error instanceof Error ? error.message : 'error');
    }
  }
}
