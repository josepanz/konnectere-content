import { Injectable } from '@nestjs/common';
import type { StoredSession } from '@konnectere/bff-kit';
import { ContentRepository } from '../repository/content.repository.js';

const TOUCH_INTERVAL_MS = 60_000;

/** Registra (con throttling) los usuarios que usan el servicio, para poder hacer broadcast por permiso. */
@Injectable()
export class PresenceService {
  private readonly last = new Map<string, number>();

  constructor(private readonly repo: ContentRepository) {}

  async touch(
    session: Pick<StoredSession, 'userId' | 'permissions'> & { username?: string },
    now = Date.now(),
  ): Promise<void> {
    const previous = this.last.get(session.userId);
    if (previous !== undefined && now - previous < TOUCH_INTERVAL_MS) return;
    this.last.set(session.userId, now);
    if (this.last.size > 10_000) this.last.clear();
    await this.repo.touchUser(session.userId, session.permissions, session.username);
  }
}
