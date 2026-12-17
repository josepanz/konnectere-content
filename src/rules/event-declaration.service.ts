import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  type EventPatch,
  type EventRecord,
  MessagingRepository,
} from '../repository/messaging.repository.js';
import { deepEqual } from './paths.js';
import type { DefinitionsInput } from './rule.dto.js';
import { RuleSeeder } from './rule-seeder.service.js';

export type DeclarationStatus = 'created' | 'updated' | 'adopted' | 'unchanged' | 'rejected';
export interface DeclarationResult {
  key: string;
  status: DeclarationStatus;
  reason?: string;
}

/**
 * `PUT /internal/events/definitions`: cada productor declara sus eventos (catálogo autoalimentado). Sólo puede declarar
 * claves con el prefijo de su `source`. Al re-declarar se actualiza el contrato (nombre, descripción, contextSchema,
 * resourceType) pero NO lo que ajusta el operador (canales por defecto, obligatorio, severidad, plantillas, activo).
 */
type DeclaredEvent = DefinitionsInput['events'][number];

/** Cambios del contrato declarado (nombre, descripción, contextSchema, resourceType) respecto de lo guardado. */
function contractPatch(
  existing: EventRecord,
  item: DeclaredEvent,
  adoptAs: string | undefined,
): EventPatch {
  const patch: EventPatch = {};
  if (adoptAs) patch.source = adoptAs;
  if (existing.name !== item.name) patch.name = item.name;
  if (item.description !== undefined && existing.description !== item.description) {
    patch.description = item.description;
  }
  if (item.contextSchema && !deepEqual(existing.contextSchema, item.contextSchema)) {
    patch.contextSchema = item.contextSchema;
  }
  if (item.resourceType !== undefined && existing.resourceType !== item.resourceType) {
    patch.resourceType = item.resourceType;
  }
  return patch;
}

@Injectable()
export class EventDeclarationService {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly seeder: RuleSeeder,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  sourceOf(serviceId: string): string {
    return this.config.messaging.rules.sourceAliases.get(serviceId) ?? serviceId;
  }

  async declare(serviceId: string, input: DefinitionsInput) {
    const source = this.sourceOf(serviceId);
    const foreign = input.events.filter((e) => !e.key.startsWith(`${source}.`));
    if (foreign.length > 0) {
      throw new ForbiddenException(
        `Sólo se pueden declarar eventos con el prefijo "${source}.": ${foreign.map((e) => e.key).join(', ')}`,
      );
    }
    const actor = `service:${serviceId}`;
    const results: DeclarationResult[] = [];
    for (const item of input.events) {
      const result = await this.declareOne(source, actor, item);
      results.push(result);
      if (result.status !== 'rejected') await this.seeder.seedRules(item.key);
    }
    return { source, results };
  }

  private async declareOne(
    source: string,
    actor: string,
    item: DeclaredEvent,
  ): Promise<DeclarationResult> {
    const existing = await this.repo.findEventByKey(item.key);
    if (!existing) return this.create(source, actor, item);
    const adopting = existing.source === null && !existing.system;
    if (existing.source !== source && !adopting) {
      return {
        key: item.key,
        status: 'rejected',
        reason: `owned_by:${existing.source ?? 'system'}`,
      };
    }
    const patch = contractPatch(existing, item, adopting ? source : undefined);
    if (Object.keys(patch).length === 0) return { key: item.key, status: 'unchanged' };
    const updated = await this.repo.updateEvent(existing.id, patch, existing.version, actor);
    if (updated === 'conflict') {
      return { key: item.key, status: 'rejected', reason: 'concurrent_change_retry' };
    }
    if (!updated) return { key: item.key, status: 'rejected', reason: 'deleted_concurrently' };
    return { key: item.key, status: adopting ? 'adopted' : 'updated' };
  }

  /** Alta del evento declarado (y de sus reglas por defecto, si el catálogo trae alguna). */
  private async create(
    source: string,
    actor: string,
    item: DeclaredEvent,
  ): Promise<DeclarationResult> {
    const created = await this.repo.createEvent({
      key: item.key,
      name: item.name,
      description: item.description ?? '',
      category: item.category ?? source,
      severity: item.severity ?? 'info',
      mandatory: item.mandatory ?? false,
      defaultChannels: item.defaultChannels,
      templates: {},
      active: true,
      source,
      contextSchema: item.contextSchema ?? [],
      resourceType: item.resourceType ?? null,
      createdBy: actor,
    });
    if (!created) return this.declareOne(source, actor, item); // otro proceso lo creó en el medio
    return { key: item.key, status: 'created' };
  }
}
