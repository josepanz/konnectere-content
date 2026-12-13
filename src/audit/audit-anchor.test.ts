import { describe, expect, it, vi } from 'vitest';
import type { DataAuditService } from '@konnectere/bff-kit';
import { AuditAnchorJob, anchorIntervalFromEnv } from './audit-anchor.job.js';

describe('AuditAnchorJob', () => {
  const config = (enabled: boolean) => ({ enabled }) as never;

  it('lee DATA_AUDIT_ANCHOR_INTERVAL_MS: default 1 h, 0 lo apaga, inválido falla', () => {
    expect(anchorIntervalFromEnv({})).toBe(3_600_000);
    expect(anchorIntervalFromEnv({ DATA_AUDIT_ANCHOR_INTERVAL_MS: '0' })).toBe(0);
    expect(anchorIntervalFromEnv({ DATA_AUDIT_ANCHOR_INTERVAL_MS: '60000' })).toBe(60_000);
    expect(() => anchorIntervalFromEnv({ DATA_AUDIT_ANCHOR_INTERVAL_MS: 'x' })).toThrow('inválida');
    expect(() => anchorIntervalFromEnv({ DATA_AUDIT_ANCHOR_INTERVAL_MS: '-1' })).toThrow(
      'inválida',
    );
  });

  it('tick crea el ancla, tolera errores y no se solapa', async () => {
    const anchor = vi
      .fn()
      .mockResolvedValueOnce({ id: 1, rows: 4, digest: 'd' })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('db caída'));
    const job = new AuditAnchorJob({ anchor } as unknown as DataAuditService, config(true), 10);
    expect(await job.tick()).toBe(true);
    expect(await job.tick()).toBe(false);
    expect(await job.tick()).toBe(false);
    expect(anchor).toHaveBeenCalledTimes(3);
  });

  it('programa el intervalo solo si la auditoría está activa y el intervalo es > 0', async () => {
    vi.useFakeTimers();
    try {
      const anchor = vi.fn().mockResolvedValue(null);
      const service = { anchor } as unknown as DataAuditService;
      const off = new AuditAnchorJob(service, config(false), 10);
      off.onModuleInit();
      const zero = new AuditAnchorJob(service, config(true), 0);
      zero.onModuleInit();
      await vi.advanceTimersByTimeAsync(100);
      expect(anchor).not.toHaveBeenCalled();
      const on = new AuditAnchorJob(service, config(true), 10);
      on.onModuleInit();
      await vi.advanceTimersByTimeAsync(35);
      expect(anchor).toHaveBeenCalledTimes(3);
      on.onModuleDestroy();
      await vi.advanceTimersByTimeAsync(100);
      expect(anchor).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
