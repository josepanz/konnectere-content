import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ContentRepository } from '../repository/content.repository.js';
import { RECIPIENT_RESOLVER, RecipientResolver } from '../targeting/recipient-resolver.js';
import { selectorProblem } from '../targeting/target.js';
import type { Selector, TargetSpec } from '../targeting/target.types.js';
import { getPath } from './paths.js';
import type { RecipientSpec, RecipientSpecType, RuleRecord } from './rule.types.js';
import { type RuleScope } from './scope.js';
import { renderVars } from './vars.js';

const MAX_CONTEXT_IDS = 1000;

export interface ResolvedRecipients {
  /** Unión sin repetidos, en orden de aparición, ya sin exclusiones. */
  userIds: string[];
  /** Personas que aporta cada bloque (tras exclusiones); los bloques pueden solaparse. */
  bySpec: { type: RecipientSpecType; count: number }[];
  warnings: string[];
}

const validId = (v: string): boolean => v.length > 0 && v.length <= 128 && !/\p{Cc}/u.test(v);

/** Ids de un valor del contexto: escalar o lista de escalares (texto o número). */
function idsFromValue(value: unknown, path: string, warnings: string[]): string[] {
  if (value === undefined || value === null) {
    warnings.push(`context_path_missing:${path}`);
    return [];
  }
  const items = Array.isArray(value) ? value : [value];
  const ids: string[] = [];
  for (const item of items) {
    const id = typeof item === 'number' ? String(item) : item;
    if (typeof id === 'string' && validId(id)) ids.push(id);
    else warnings.push(`context_path_invalid:${path}`);
  }
  if (ids.length > MAX_CONTEXT_IDS) {
    warnings.push(`context_path_truncated:${path}`);
    return ids.slice(0, MAX_CONTEXT_IDS);
  }
  return ids;
}

/**
 * Resuelve las especificaciones de destinatarios de una regla: personas fijas, permiso, ids del contexto del evento
 * y jerarquía (reutiliza el `RecipientResolver` de broadcasts). Resultado determinístico, sin repetidos y acotado
 * por `RECIPIENT_MAX`; las exclusiones (actor, lista fija) se aplican al final.
 */
@Injectable()
export class RuleRecipients {
  constructor(
    private readonly content: ContentRepository,
    @Inject(RECIPIENT_RESOLVER) private readonly resolver: RecipientResolver,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async resolve(
    rule: Pick<RuleRecord, 'recipients' | 'excludeActor' | 'excludeUserIds'>,
    scope: RuleScope,
  ): Promise<ResolvedRecipients> {
    const warnings: string[] = [];
    const excluded = new Set(rule.excludeUserIds);
    const actorId = (scope['actor'] as { id?: string } | undefined)?.id;
    if (rule.excludeActor && actorId) excluded.add(actorId);

    const union = new Set<string>();
    const bySpec: ResolvedRecipients['bySpec'] = [];
    for (const spec of rule.recipients) {
      const ids = [...new Set(await this.resolveSpec(spec, scope, warnings))].filter(
        (id) => !excluded.has(id),
      );
      bySpec.push({ type: spec.type, count: ids.length });
      for (const id of ids) union.add(id);
    }
    const max = this.config.messaging.recipients.max;
    if (union.size > max) {
      throw new UnprocessableEntityException(
        `Los destinatarios de la regla superan ${max} usuarios (RECIPIENT_MAX)`,
      );
    }
    return { userIds: [...union], bySpec, warnings };
  }

  private async resolveSpec(
    spec: RecipientSpec,
    scope: RuleScope,
    warnings: string[],
  ): Promise<string[]> {
    switch (spec.type) {
      case 'users':
        return spec.userIds;
      case 'permission': {
        const out: string[] = [];
        for (const permission of spec.permissions) {
          out.push(...(await this.content.findUserIdsByPermission(permission)).sort());
        }
        return out;
      }
      case 'context':
        return idsFromValue(getPath(scope, spec.path), spec.path, warnings);
      case 'target': {
        const target = this.renderTarget(spec.target, scope, warnings);
        if (!target) return [];
        return this.resolver.resolve(target, spec.permission);
      }
    }
  }

  /** Sustituye `{{variables}}` de los selectores; descarta los que quedan incompletos. `null` = sin destino. */
  private renderTarget(
    target: TargetSpec,
    scope: RuleScope,
    warnings: string[],
  ): TargetSpec | null {
    if (target.type === 'ALL') return target;
    const selectors: Selector[] = [];
    for (const raw of target.selectors) {
      const rendered: Selector = {};
      let ok = true;
      for (const key of ['tenant', 'group', 'unit', 'user'] as const) {
        const value = raw[key];
        if (value === undefined) continue;
        const { output, missing, invalid } = renderVars(value, scope, 'text');
        if (missing.length > 0 || invalid.length > 0 || !validId(output)) {
          warnings.push(`target_selector_dropped:${key}`);
          ok = false;
          break;
        }
        rendered[key] = output;
      }
      if (ok && selectorProblem(target.type, rendered) === null) selectors.push(rendered);
      else if (ok) warnings.push('target_selector_dropped:invalid');
    }
    return selectors.length > 0 ? { type: target.type, selectors } : null;
  }
}
