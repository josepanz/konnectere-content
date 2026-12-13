import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ChannelRegistry } from '../channels/registry.js';
import { canonicalJson, sha256Hex } from '../common/crypto.js';
import type { CallerContext } from '../messages/message.service.js';
import { toResult } from '../messages/message.mappers.js';
import { ContentRepository } from '../repository/content.repository.js';

export interface TopicMessage {
  topic: string;
  title: string;
  body: string;
  link?: string | undefined;
  data?: Record<string, unknown> | undefined;
}

/** Push por tópicos (FCM): envío a un tópico y alta/baja de los tokens FCM de usuarios. */
@Injectable()
export class PushTopicService {
  constructor(
    private readonly repo: ContentRepository,
    private readonly registry: ChannelRegistry,
  ) {}

  private topics() {
    const topics = this.registry.topics;
    if (!topics)
      throw new ServiceUnavailableException('FCM no configurado (PUSH_PROVIDERS sin fcm)');
    return topics;
  }

  /** Envía a un tópico con idempotencia por (llamador, clave); queda en el ledger como mensaje `push`. */
  async send(message: TopicMessage, idempotencyKey: string, caller: CallerContext) {
    const topics = this.topics();
    const contentHash = sha256Hex(canonicalJson(message));
    const { record, created } = await this.repo.createMessage({
      channel: 'push',
      callerId: caller.callerId,
      idempotencyKey,
      sourceService: caller.sourceService,
      userReference: caller.userReference ?? null,
      requestId: caller.requestId ?? null,
      recipient: `topic:${message.topic}`,
      templateKey: null,
      contentHash,
      contentPolicy: 'NONE',
    });
    if (!created) {
      if (record.contentHash !== contentHash) {
        throw new ConflictException('La Idempotency-Key ya se usó con un contenido distinto');
      }
      return { result: toResult(record, true), created: false };
    }
    const outcome = await topics.sendToTopic(message.topic, {
      title: message.title,
      body: message.body,
      ...(message.link ? { link: message.link } : {}),
      ...(message.data ? { data: message.data } : {}),
    });
    const status =
      outcome.outcome === 'accepted'
        ? 'ACCEPTED'
        : outcome.outcome === 'rejected'
          ? 'REJECTED'
          : 'UNAVAILABLE';
    const updated = await this.repo.updateMessage(record.id, {
      status,
      provider: 'fcm',
      error: status === 'ACCEPTED' ? null : (outcome.reason ?? null),
    });
    return { result: toResult(updated, false), created: true };
  }

  async subscribe(topic: string, userIds: readonly string[]) {
    return this.membership('subscribe', topic, userIds);
  }

  async unsubscribe(topic: string, userIds: readonly string[]) {
    return this.membership('unsubscribe', topic, userIds);
  }

  private async membership(
    method: 'subscribe' | 'unsubscribe',
    topic: string,
    userIds: readonly string[],
  ) {
    const topics = this.topics();
    const tokens = (await this.repo.listPushSubscriptions([...new Set(userIds)]))
      .filter((s) => s.kind === 'fcm')
      .map((s) => s.target);
    if (tokens.length === 0) {
      throw new UnprocessableEntityException(
        'Los usuarios indicados no tienen tokens FCM registrados',
      );
    }
    const result = await topics[method](topic, tokens);
    return { topic, tokens: tokens.length, ...result };
  }
}
