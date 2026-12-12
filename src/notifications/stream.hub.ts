import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Notification } from '@konnectere/contracts';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

export type StreamEventName = 'notification.created' | 'notification.read' | 'unread-count';

export interface StreamEnvelope {
  userId: string;
  event: StreamEventName;
  data: Notification | { id: string } | { count: number };
}

export type StreamListener = (envelope: StreamEnvelope) => void;

/** Transporte del fan-out entre réplicas. */
export interface PubSub {
  publish(envelope: StreamEnvelope): Promise<void>;
  /** Registra el handler de todos los mensajes; devuelve la función para cerrar. */
  subscribe(handler: StreamListener): Promise<() => Promise<void>>;
}

export const PUBSUB = Symbol('PUBSUB');

/** En memoria: SSE local por instancia (sin Redis). */
export class LocalPubSub implements PubSub {
  private readonly handlers = new Set<StreamListener>();

  publish(envelope: StreamEnvelope): Promise<void> {
    for (const handler of [...this.handlers]) handler(envelope);
    return Promise.resolve();
  }

  subscribe(handler: StreamListener): Promise<() => Promise<void>> {
    this.handlers.add(handler);
    return Promise.resolve(() => {
      this.handlers.delete(handler);
      return Promise.resolve();
    });
  }
}

export const STREAM_CHANNEL = 'knx:content:stream';

/** Subconjunto de ioredis necesario (publicador + suscriptor). */
export interface RedisPubSubClient {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  quit(): Promise<unknown>;
}

/** Redis pub/sub: todas las réplicas (incluida la emisora) reciben cada evento. */
export class RedisPubSub implements PubSub {
  private readonly logger = new Logger('RedisPubSub');

  constructor(
    private readonly publisher: RedisPubSubClient,
    private readonly subscriber: RedisPubSubClient,
  ) {}

  static fromUrl(url: string): RedisPubSub {
    return new RedisPubSub(new Redis(url), new Redis(url));
  }

  async publish(envelope: StreamEnvelope): Promise<void> {
    await this.publisher.publish(STREAM_CHANNEL, JSON.stringify(envelope));
  }

  async subscribe(handler: StreamListener): Promise<() => Promise<void>> {
    this.subscriber.on('message', (channel, message) => {
      if (channel !== STREAM_CHANNEL) return;
      try {
        handler(JSON.parse(message) as StreamEnvelope);
      } catch (error) {
        this.logger.warn(
          `Mensaje de stream inválido: ${error instanceof Error ? error.message : error}`,
        );
      }
    });
    await this.subscriber.subscribe(STREAM_CHANNEL);
    return async () => {
      await this.subscriber.unsubscribe(STREAM_CHANNEL);
      await this.subscriber.quit();
      await this.publisher.quit();
    };
  }
}

/** Reparte los eventos del pub/sub a las conexiones SSE abiertas en esta instancia. */
@Injectable()
export class StreamHub implements OnModuleInit, OnModuleDestroy {
  private readonly listeners = new Map<string, Set<StreamListener>>();
  private close: (() => Promise<void>) | undefined;

  constructor(
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    this.close = await this.pubsub.subscribe((envelope) => {
      for (const listener of [...(this.listeners.get(envelope.userId) ?? [])]) listener(envelope);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.close?.();
  }

  emit(envelope: StreamEnvelope): Promise<void> {
    return this.pubsub.publish(envelope);
  }

  connections(userId: string): number {
    return this.listeners.get(userId)?.size ?? 0;
  }

  /** `true` si el usuario ya alcanzó el máximo de conexiones SSE en esta instancia. */
  isFull(userId: string): boolean {
    return this.connections(userId) >= this.config.notifications.sseMaxPerUser;
  }

  listen(userId: string, listener: StreamListener): () => void {
    const set = this.listeners.get(userId) ?? new Set<StreamListener>();
    set.add(listener);
    this.listeners.set(userId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(userId);
    };
  }
}
