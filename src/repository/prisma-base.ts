import { type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { ContentRepository } from './content.repository.js';

/** Conexión, ping y advisory locks. Las subclases (abstractas) agregan los métodos del puerto por grupos. */
export abstract class PrismaBase extends ContentRepository implements OnModuleDestroy {
  /** Cliente compartido con `PrismaMessagingRepository` (un único pool de conexiones). */
  readonly prisma: PrismaClient;

  constructor(databaseUrl: string) {
    super();
    this.prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  // ---- locks ----
  async tryWithAdvisoryLock(lockId: number, fn: () => Promise<void>): Promise<boolean> {
    // pg_try_advisory_xact_lock: el lock vive lo que la transacción y se libera solo ante un corte.
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { locked: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(${lockId}) AS locked`;
        if (!rows[0]?.locked) return false;
        await fn();
        return true;
      },
      { timeout: 10 * 60_000, maxWait: 5_000 },
    );
  }
}
