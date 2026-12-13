import {
  BadGatewayException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';
import type { TargetSpec } from './target.types.js';

/**
 * Puerto de resolución de destinatarios por jerarquía. Adaptadores:
 * - `claims` (por defecto): atributos de usuario que otros BFFs informan a content por M2M (`known_user`).
 * - `http`: delega en un endpoint configurable que devuelve los miembros (p. ej. un directorio propio).
 */
export abstract class RecipientResolver {
  abstract readonly id: string;
  /** Ids de usuario del destino; con `permission`, la intersección con los usuarios que la tienen. */
  abstract resolve(target: TargetSpec | undefined, permission?: string | null): Promise<string[]>;
}

export const RECIPIENT_RESOLVER = Symbol('RECIPIENT_RESOLVER');

async function intersect(
  repo: ContentRepository,
  ids: string[],
  permission: string | null | undefined,
): Promise<string[]> {
  if (!permission) return ids;
  const allowed = new Set(await repo.findUserIdsByPermission(permission));
  return ids.filter((id) => allowed.has(id));
}

function checkCap(ids: string[], max: number): string[] {
  const unique = [...new Set(ids)];
  if (unique.length > max) {
    throw new UnprocessableEntityException(
      `El destino alcanza más de ${max} usuarios (RECIPIENT_MAX)`,
    );
  }
  return unique;
}

@Injectable()
export class ClaimsRecipientResolver extends RecipientResolver {
  readonly id = 'claims';

  constructor(
    private readonly repo: ContentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  async resolve(target: TargetSpec | undefined, permission?: string | null): Promise<string[]> {
    const max = this.config.messaging.recipients.max;
    let ids: string[];
    if (!target || (target.type === 'ALL' && permission)) {
      ids = permission ? await this.repo.findUserIdsByPermission(permission) : [];
      return checkCap(ids, max);
    }
    if (target.type === 'USER') {
      ids = target.selectors.flatMap((s) => (s.user ? [s.user] : []));
    } else {
      // +1 para detectar que se pasó del tope sin traer todo.
      ids = await this.repo.findUserIdsBySelectors(
        target.type === 'ALL' ? null : target.selectors,
        max + 1,
      );
    }
    return checkCap(await intersect(this.repo, ids, permission), max);
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Respuesta esperada del directorio externo: `{ "userIds": ["..."] }`. */
@Injectable()
export class HttpRecipientResolver extends RecipientResolver {
  readonly id = 'http';

  constructor(
    private readonly repo: ContentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {
    super();
  }

  async resolve(target: TargetSpec | undefined, permission?: string | null): Promise<string[]> {
    const { http, max } = this.config.messaging.recipients;
    if (!target) return checkCap(await intersect(this.repo, [], permission), max);
    if (target.type === 'USER') {
      const ids = target.selectors.flatMap((s) => (s.user ? [s.user] : []));
      return checkCap(await intersect(this.repo, ids, permission), max);
    }
    if (!http.url) throw new BadGatewayException('RECIPIENT_HTTP_URL no configurada');
    let response: Response;
    try {
      response = await this.fetchImpl(http.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...http.headers },
        body: JSON.stringify({ type: target.type, selectors: target.selectors }),
        signal: AbortSignal.timeout(http.timeoutMs),
      });
    } catch {
      throw new BadGatewayException('El directorio de destinatarios no respondió');
    }
    if (!response.ok) {
      throw new BadGatewayException(
        `El directorio de destinatarios respondió HTTP ${response.status}`,
      );
    }
    const body: unknown = await response.json().catch(() => undefined);
    const userIds = (body as { userIds?: unknown } | undefined)?.userIds;
    if (
      !Array.isArray(userIds) ||
      !userIds.every((u) => typeof u === 'string' && u.length <= 128)
    ) {
      throw new BadGatewayException(
        'Respuesta inválida del directorio: se espera { userIds: string[] }',
      );
    }
    return checkCap(await intersect(this.repo, userIds as string[], permission), max);
  }
}
