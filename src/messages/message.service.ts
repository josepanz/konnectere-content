import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ChannelRegistry, deliverPush, deliverWithFallback } from '../channels/registry.js';
import { isSafeActionUrl } from '../common/url.js';
import { ContentCipher, canonicalJson, maskRecipient, sha256Hex } from '../common/crypto.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { NotificationService } from '../notifications/notification.service.js';
import {
  type ContentPolicy,
  ContentRepository,
  decodeCursor,
  encodeCursor,
  type MessageRecord,
  type MessageStatus,
  type SeverityKey,
} from '../repository/content.repository.js';
import { TemplateService, type RenderedContent } from '../templates/template.service.js';
import type { MessageResult, SendMessageRequest } from './message.dto.js';
import { isSimulated, toResult, toSummary } from './message.mappers.js';

export { isSimulated, toResult };

export interface CallerContext {
  /** Identidad autenticada (id de la API key) o `admin:<userId>` para envíos manuales. */
  callerId: string;
  /** Servicio origen declarado (`X-Source-Service`) o, por defecto, el id del llamador. */
  sourceService: string;
  userReference?: string | undefined;
  requestId?: string | undefined;
}

interface Outcome {
  status: MessageStatus;
  provider: string | null;
  error: string | null;
  /** Destinatarios resueltos al entregar (push/inbox). */
  recipients?: number;
  /** Id del mensaje en el proveedor (SMS), para consultar el estado de entrega. */
  providerMessageId?: string;
}

export interface SendOutcome {
  result: MessageResult;
  created: boolean;
  /** Destinatarios resueltos en ESTA entrega; ausente si no se entregó (replay de un resultado ya guardado). */
  recipients?: number;
}

@Injectable()
export class MessageService {
  private readonly cipher: ContentCipher;

  constructor(
    private readonly repo: ContentRepository,
    private readonly templates: TemplateService,
    private readonly registry: ChannelRegistry,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.cipher = new ContentCipher(config.encryption.keys, config.encryption.activeKeyId);
  }

  /**
   * Envía un mensaje con idempotencia por (llamador, `Idempotency-Key`):
   * - misma clave y mismo contenido: devuelve el resultado guardado (`replayed: true`); si quedó
   *   `UNAVAILABLE` (fallo transitorio) o `PENDING` más viejo que `MESSAGE_PENDING_RETRY_SECONDS`
   *   (el proceso cayó entre el INSERT y el UPDATE) se reintenta la entrega sobre el mismo registro;
   * - misma clave y contenido distinto: 409.
   */
  async send(
    request: SendMessageRequest,
    idempotencyKey: string,
    caller: CallerContext,
  ): Promise<SendOutcome> {
    const contentHash = sha256Hex(canonicalJson(request));
    const existing = await this.repo.findMessageByKey(caller.callerId, idempotencyKey);
    if (existing) return this.replay(existing, contentHash, request);

    this.assertAction(request);
    const policy: ContentPolicy = request.contentPolicy ?? 'NONE';
    if (policy === 'AUDIT' && !this.cipher.enabled) {
      throw new UnprocessableEntityException(
        'contentPolicy AUDIT requiere CONTENT_ENCRYPTION_KEYS',
      );
    }
    const content = await this.build(request); // 422 si falta plantilla o falla el render
    const { record, created } = await this.repo.createMessage({
      channel: request.channel,
      callerId: caller.callerId,
      idempotencyKey,
      sourceService: caller.sourceService,
      userReference: caller.userReference ?? null,
      requestId: caller.requestId ?? null,
      recipient: this.recipientLabel(request),
      templateKey: request.template ?? null,
      contentHash,
      contentPolicy: policy,
    });
    if (!created) return this.replay(record, contentHash, request);
    const dispatched = await this.dispatch(record, request, content);
    return { result: toResult(dispatched.record, false), created: true, ...dispatched.extra };
  }

  /** `actionUrl` sólo puede ser una ruta relativa o https a un host permitido; etiqueta y URL van juntas. */
  private assertAction(request: SendMessageRequest): void {
    if (!!request.actionLabel !== !!request.actionUrl) {
      throw new BadRequestException('actionLabel y actionUrl deben indicarse juntos');
    }
    if (
      request.actionUrl &&
      !isSafeActionUrl(request.actionUrl, this.config.messaging.actionUrlAllowedHosts)
    ) {
      throw new BadRequestException(
        'actionUrl no permitida: usar una ruta relativa (/ruta) o https a un host permitido',
      );
    }
  }

  private async replay(
    existing: MessageRecord,
    contentHash: string,
    request: SendMessageRequest,
  ): Promise<SendOutcome> {
    if (existing.contentHash !== contentHash) {
      throw new ConflictException('La Idempotency-Key ya se usó con un contenido distinto');
    }
    if (this.isRetryable(existing)) {
      const content = await this.build(request);
      const dispatched = await this.dispatch(existing, request, content);
      return { result: toResult(dispatched.record, true), created: false, ...dispatched.extra };
    }
    return { result: toResult(existing, true), created: false };
  }

  private isRetryable(record: MessageRecord): boolean {
    if (record.status === 'UNAVAILABLE') return true;
    return (
      record.status === 'PENDING' &&
      Date.now() - record.updatedAt.getTime() >= this.config.pendingRetryMs
    );
  }

  private recipientLabel(request: SendMessageRequest): string | null {
    if (request.to) return maskRecipient(request.to);
    if (request.userIds) return `users:${new Set(request.userIds).size}`;
    if (request.permission) return `permission:${request.permission}`;
    return null;
  }

  /** Contenido final: plantilla renderizada o contenido directo. */
  private async build(request: SendMessageRequest): Promise<RenderedContent> {
    if (request.template) {
      return this.templates.render({
        key: request.template,
        channel: request.channel,
        locale: request.locale,
        brandId: request.brandId,
        data: request.templateData ?? {},
      });
    }
    const text = request.text ?? request.body ?? '';
    return {
      ...(request.subject ? { subject: request.subject } : {}),
      ...(request.channel === 'email' && request.body ? { html: request.body } : {}),
      text,
      templateKey: '',
      templateVersion: 0,
      locale: request.locale ?? this.config.defaultLocale,
    };
  }

  private async dispatch(
    record: MessageRecord,
    request: SendMessageRequest,
    content: RenderedContent,
  ): Promise<{ record: MessageRecord; extra: { recipients?: number } }> {
    let outcome: Outcome;
    try {
      outcome = await this.deliver(record, request, content);
    } catch (error) {
      outcome = {
        status: 'UNAVAILABLE',
        provider: record.provider,
        error: error instanceof Error ? error.message.slice(0, 300) : 'error interno',
      };
    }
    const audit =
      record.contentPolicy === 'AUDIT' && this.cipher.enabled && !record.contentEnc
        ? this.cipher.seal(JSON.stringify({ to: request.to, userIds: request.userIds, ...content }))
        : undefined;
    const { recipients, providerMessageId, ...stored } = outcome;
    const updated = await this.repo.updateMessage(record.id, {
      ...stored,
      ...(providerMessageId && stored.provider !== 'log'
        ? { providerMessageId, deliveryState: 'PENDING' as const }
        : {}),
      ...(audit
        ? {
            contentEnc: audit.payload,
            contentKeyId: audit.keyId,
            contentExpiresAt: new Date(
              Date.now() + this.config.encryption.retentionDays * 86_400_000,
            ),
          }
        : {}),
    });
    return { record: updated, extra: recipients === undefined ? {} : { recipients } };
  }

  private async deliver(
    record: MessageRecord,
    request: SendMessageRequest,
    content: RenderedContent,
  ): Promise<Outcome> {
    switch (request.channel) {
      case 'email': {
        const to = request.to as string;
        const { result, provider } = await deliverWithFallback(this.registry.email, (p) =>
          p.send({
            to,
            subject: content.subject ?? '',
            text: content.text,
            ...(content.html ? { html: content.html } : {}),
          }),
        );
        return this.fromResult(result, provider);
      }
      case 'sms': {
        const to = request.to as string;
        const { result, provider } = await deliverWithFallback(this.registry.sms, (p) =>
          p.send({ to, text: content.text }),
        );
        return {
          ...this.fromResult(result, provider),
          ...(result.providerMessageId ? { providerMessageId: result.providerMessageId } : {}),
        };
      }
      case 'push':
        return this.deliverPush(request, content);
      case 'inbox':
        return this.deliverInbox(record, request, content);
    }
  }

  private fromResult(
    result: { outcome: 'accepted' | 'rejected' | 'unavailable'; reason?: string | undefined },
    provider: string | undefined,
  ): Outcome {
    const status: MessageStatus =
      result.outcome === 'accepted'
        ? 'ACCEPTED'
        : result.outcome === 'rejected'
          ? 'REJECTED'
          : 'UNAVAILABLE';
    return {
      status,
      provider: provider ?? null,
      error: status === 'ACCEPTED' ? null : (result.reason ?? null),
    };
  }

  /** Destinatarios: lista explícita o usuarios vistos con el permiso. */
  async resolveUsers(
    request: Pick<SendMessageRequest, 'userIds' | 'permission'>,
  ): Promise<string[]> {
    if (request.userIds) return [...new Set(request.userIds)];
    if (request.permission) return this.repo.findUserIdsByPermission(request.permission);
    return [];
  }

  /** Cantidad de destinatarios: la resuelta al entregar o, en un replay sin entrega, la actual. */
  async recipientsOf(
    request: Pick<SendMessageRequest, 'userIds' | 'permission'>,
    sent: Pick<SendOutcome, 'recipients'>,
  ): Promise<number> {
    return sent.recipients ?? (await this.resolveUsers(request)).length;
  }

  private async deliverPush(
    request: SendMessageRequest,
    content: RenderedContent,
  ): Promise<Outcome> {
    const users = await this.resolveUsers(request);
    const subs = users.length > 0 ? await this.repo.listPushSubscriptions(users) : [];
    if (subs.length === 0)
      return {
        status: 'REJECTED',
        provider: null,
        error: 'sin suscripciones push',
        recipients: users.length,
      };
    const outcome = await deliverPush(
      this.registry.push,
      {
        title: content.subject ?? '',
        body: content.text,
        ...(request.link ? { link: request.link } : {}),
        ...(request.data ? { data: request.data } : {}),
      },
      subs.map((s) => ({
        id: s.id,
        kind: s.kind,
        target: s.target,
        ...(s.subscription ? { subscription: s.subscription } : {}),
      })),
    );
    await this.repo.removePushSubscriptionsByIds(outcome.gone);
    const provider = outcome.delivered.join(',') || outcome.provider || null;
    const recipients = users.length;
    if (outcome.accepted > 0) return { status: 'ACCEPTED', provider, error: null, recipients };
    if (outcome.unavailable > 0)
      return {
        status: 'UNAVAILABLE',
        provider,
        error: 'providers push no disponibles',
        recipients,
      };
    return { status: 'REJECTED', provider, error: 'push rechazado', recipients };
  }

  private async deliverInbox(
    record: MessageRecord,
    request: SendMessageRequest,
    content: RenderedContent,
  ): Promise<Outcome> {
    const users = await this.resolveUsers(request);
    if (users.length === 0)
      return { status: 'REJECTED', provider: 'inbox', error: 'sin destinatarios', recipients: 0 };
    await this.notifications.createFor(users, {
      title: content.subject ?? '',
      body: content.text,
      category: request.category ?? 'general',
      severity: (request.severity ?? 'info') as SeverityKey,
      link: request.link ?? null,
      actionLabel: request.actionLabel ?? null,
      actionUrl: request.actionUrl ?? null,
      data: request.data ?? null,
      messageId: record.id,
    });
    return { status: 'ACCEPTED', provider: 'inbox', error: null, recipients: users.length };
  }

  // ---- consultas del ledger (admin) ----
  async list(filter: {
    status?: MessageStatus | undefined;
    channel?: MessageRecord['channel'] | undefined;
    sourceService?: string | undefined;
    reference?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    cursor?: string | undefined;
    limit: number;
  }) {
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) throw new UnprocessableEntityException('cursor inválido');
    const rows = await this.repo.listMessages({
      limit: filter.limit + 1,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.channel ? { channel: filter.channel } : {}),
      ...(filter.sourceService ? { sourceService: filter.sourceService } : {}),
      ...(filter.reference ? { reference: filter.reference } : {}),
      ...(filter.from ? { from: filter.from } : {}),
      ...(filter.to ? { to: filter.to } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => this.summary(r)),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last) : null,
    };
  }

  summary(record: MessageRecord) {
    return toSummary(record);
  }

  async detail(id: string, includeContent: boolean) {
    const record = await this.repo.findMessage(id);
    if (!record) throw new NotFoundException('Mensaje no encontrado');
    let content: unknown;
    if (includeContent && record.contentEnc && record.contentKeyId) {
      content = JSON.parse(
        this.cipher.open({ payload: record.contentEnc, keyId: record.contentKeyId }),
      );
    }
    return { ...this.summary(record), ...(content !== undefined ? { content } : {}) };
  }
}
