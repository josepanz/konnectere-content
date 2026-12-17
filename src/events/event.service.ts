import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { CallerContext } from '../messages/message.service.js';
import { MessageService } from '../messages/message.service.js';
import type { SendMessageRequest } from '../messages/message.dto.js';
import type { ChannelKey } from '../repository/content.repository.js';
import {
  type EventPatch,
  type EventRecord,
  MessagingRepository,
  type NewEvent,
} from '../repository/messaging.repository.js';
import type { NotifyEventInput } from './event.dto.js';
import { SYSTEM_EVENTS } from './system-events.js';

export interface RuleCounts {
  total: number;
  active: number;
}

export function toEventView(e: EventRecord, rules: RuleCounts = { total: 0, active: 0 }) {
  return {
    id: e.id,
    key: e.key,
    name: e.name,
    description: e.description,
    category: e.category,
    severity: e.severity,
    mandatory: e.mandatory,
    system: e.system,
    defaultChannels: e.defaultChannels,
    templates: e.templates,
    source: e.source,
    contextSchema: e.contextSchema,
    resourceType: e.resourceType,
    rules,
    active: e.active,
    version: e.version,
    createdBy: e.createdBy,
    updatedBy: e.updatedBy,
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}

export interface ChannelOutcome {
  channel: ChannelKey;
  status: 'sent' | 'skipped' | 'failed';
  reason?: string;
  messageId?: string;
  replayed?: boolean;
}

/** Clave de plantilla por defecto de un evento: la propia clave con `.` -> `-` (las plantillas no admiten puntos). */
export const defaultTemplateKey = (eventKey: string): string => eventKey.replaceAll('.', '-');

@Injectable()
export class EventService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EventService.name);

  constructor(
    private readonly repo: MessagingRepository,
    private readonly messages: MessageService,
  ) {}

  /** Siembra los eventos de sistema (seguridad) que falten; no pisa ediciones. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      for (const event of SYSTEM_EVENTS) await this.repo.createEvent(event);
    } catch (error) {
      this.logger.warn(
        `No se pudo sembrar el catálogo de eventos: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  // ---- administración ----
  async create(input: Omit<NewEvent, 'createdBy' | 'system'>, actor: string) {
    const created = await this.repo.createEvent({ ...input, createdBy: actor });
    if (!created) throw new ConflictException('Ya existe un evento con esa clave');
    return toEventView(created);
  }

  async list() {
    const [events, counts] = await Promise.all([
      this.repo.listEvents(),
      this.repo.countRulesByEvent(),
    ]);
    return events.map((e) => toEventView(e, counts.get(e.key)));
  }

  async get(id: string) {
    const event = await this.repo.findEvent(id);
    if (!event) throw new NotFoundException('Evento no encontrado');
    return toEventView(event, (await this.repo.countRulesByEvent()).get(event.key));
  }

  async update(id: string, patch: EventPatch, expectedVersion: number, actor: string) {
    const current = await this.repo.findEvent(id);
    if (!current) throw new NotFoundException('Evento no encontrado');
    if (current.system && patch.mandatory === false && current.mandatory) {
      throw new ConflictException('Un evento de sistema obligatorio no puede dejar de serlo');
    }
    const updated = await this.repo.updateEvent(id, patch, expectedVersion, actor);
    if (updated === 'conflict')
      throw new ConflictException('El evento cambió: recargar y reintentar');
    if (!updated) throw new NotFoundException('Evento no encontrado');
    return toEventView(updated, (await this.repo.countRulesByEvent()).get(updated.key));
  }

  async remove(id: string): Promise<void> {
    const current = await this.repo.findEvent(id);
    if (!current) throw new NotFoundException('Evento no encontrado');
    if (current.system) throw new ConflictException('Los eventos de sistema no se pueden borrar');
    await this.repo.deleteEvent(id);
  }

  // ---- disparo M2M ----

  /**
   * Dispara un evento a un usuario por los canales por defecto del evento, menos los que el usuario desactivó
   * (salvo eventos obligatorios). Idempotente por canal: la clave de cada envío es `<Idempotency-Key>:<canal>`.
   */
  async notifyUser(input: NotifyEventInput, idempotencyKey: string, caller: CallerContext) {
    const event = await this.repo.findEventByKey(input.eventKey);
    if (!event?.active) throw new NotFoundException('Evento desconocido o inactivo');
    const prefs = await this.repo.listPreferences(input.userId);
    const channels: ChannelOutcome[] = [];
    for (const channel of event.defaultChannels) {
      const off =
        prefs.find((p) => p.eventKey === event.key && p.channel === channel)?.enabled === false;
      if (off && !event.mandatory) {
        channels.push({ channel, status: 'skipped', reason: 'preference_disabled' });
        continue;
      }
      const request = this.requestFor(event, channel, input);
      if (!request) {
        channels.push({ channel, status: 'skipped', reason: 'no_contact' });
        continue;
      }
      channels.push(await this.sendOne(request, `${idempotencyKey}:${channel}`, caller, channel));
    }
    return { eventKey: event.key, userId: input.userId, channels };
  }

  private async sendOne(
    request: SendMessageRequest,
    key: string,
    caller: CallerContext,
    channel: ChannelKey,
  ): Promise<ChannelOutcome> {
    try {
      const { result } = await this.messages.send(request, key, caller);
      const ok = result.status === 'ACCEPTED';
      return {
        channel,
        status: ok ? 'sent' : 'failed',
        messageId: result.id,
        replayed: result.replayed,
        ...(ok ? {} : { reason: result.error ?? result.status.toLowerCase() }),
      };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 409) throw error;
      const reason =
        error instanceof UnprocessableEntityException || error instanceof HttpException
          ? error.message
          : 'error interno';
      return { channel, status: 'failed', reason };
    }
  }

  private requestFor(
    event: EventRecord,
    channel: ChannelKey,
    input: NotifyEventInput,
  ): SendMessageRequest | null {
    const base = {
      template: event.templates[channel] ?? defaultTemplateKey(event.key),
      templateData: input.templateData ?? {},
      ...(input.locale ? { locale: input.locale } : {}),
      ...(input.brandId ? { brandId: input.brandId } : {}),
    };
    if (channel === 'email') {
      return input.contact?.email ? { channel, to: input.contact.email, ...base } : null;
    }
    if (channel === 'sms') {
      return input.contact?.phone ? { channel, to: input.contact.phone, ...base } : null;
    }
    return {
      channel,
      userIds: [input.userId],
      category: event.category,
      severity: event.severity,
      data: { eventKey: event.key },
      ...base,
    };
  }
}
