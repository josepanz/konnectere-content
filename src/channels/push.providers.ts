import { Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import { readFileSync } from 'node:fs';
import { type AppConfig, ConfigError } from '../config/app-config.js';
import {
  errorReason,
  type PushPayload,
  type PushProvider,
  type PushTarget,
  type PushTargetOutcome,
  type PushTopics,
  type TopicMembershipResult,
} from './types.js';

type VapidConfig = AppConfig['push']['vapid'];

export interface WebPushClient {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: { endpoint: string; keys?: Record<string, string> },
    payload: string,
    options?: { TTL?: number },
  ): Promise<unknown>;
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' ? status : undefined;
}

/** Web Push con claves VAPID (librería `web-push`). */
export class WebPushProvider implements PushProvider {
  readonly id = 'webpush';

  constructor(
    vapid: VapidConfig,
    private readonly client: WebPushClient = webpush,
  ) {
    if (!vapid.publicKey || !vapid.privateKey) throw new Error('webpush requiere claves VAPID');
    client.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  supports(kind: PushTarget['kind']): boolean {
    return kind === 'webpush';
  }

  async send(
    payload: PushPayload,
    targets: readonly PushTarget[],
  ): Promise<Record<string, PushTargetOutcome>> {
    const body = JSON.stringify(payload);
    const entries = await Promise.all(
      targets.map(async (target): Promise<[string, PushTargetOutcome]> => {
        const subscription = target.subscription ?? { endpoint: target.target };
        try {
          await this.client.sendNotification(subscription, body, { TTL: 3600 });
          return [target.id, 'accepted'];
        } catch (error) {
          const status = statusOf(error);
          if (status === 404 || status === 410) return [target.id, 'gone'];
          if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
            return [target.id, 'rejected'];
          }
          return [target.id, 'unavailable'];
        }
      }),
    );
    return Object.fromEntries(entries);
  }
}

/** Cliente de mensajería mínimo (subconjunto de firebase-admin). */
export interface FcmMessaging {
  send(
    message: ({ token: string } | { topic: string }) & {
      notification: { title: string; body: string };
      data?: Record<string, string>;
    },
  ): Promise<string>;
  subscribeToTopic(
    tokens: string[],
    topic: string,
  ): Promise<{ successCount: number; failureCount: number }>;
  unsubscribeFromTopic(
    tokens: string[],
    topic: string,
  ): Promise<{ successCount: number; failureCount: number }>;
}

const FCM_GONE = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/** `true` si `firebase-admin` está instalado (es una dependencia opcional: la imagen base no la trae). */
export function isFirebaseInstalled(): boolean {
  try {
    import.meta.resolve('firebase-admin/app');
    return true;
  } catch {
    return false;
  }
}

/**
 * FCM (opcional): `firebase-admin` es una `optionalDependency` que se importa dinámicamente recién al primer
 * envío; requiere credenciales de cuenta de servicio. Si se pidió `fcm` y el paquete no está instalado, falla
 * al arrancar con un mensaje claro (la imagen `-fcm` o `--build-arg WITH_FCM=true` la incluye).
 */
export class FcmPushProvider implements PushProvider {
  readonly id = 'fcm';
  private messaging: FcmMessaging | undefined;

  constructor(
    private readonly config: AppConfig['push']['fcm'],
    messaging?: FcmMessaging,
    installed: () => boolean = isFirebaseInstalled,
  ) {
    if (!messaging && !installed()) {
      throw new ConfigError(
        'PUSH_PROVIDERS incluye fcm pero firebase-admin no está instalado: usar la imagen "-fcm" ' +
          '(docker build --build-arg WITH_FCM=true) o instalar la dependencia opcional firebase-admin',
      );
    }
    this.messaging = messaging;
  }

  supports(kind: PushTarget['kind']): boolean {
    return kind === 'fcm';
  }

  /** Tópicos FCM: envío a un tópico y alta/baja de tokens. Cada operación inicializa el cliente recién al usarse. */
  readonly topics: PushTopics = {
    sendToTopic: async (topic, payload) => {
      try {
        const messaging = await this.client();
        await messaging.send({
          topic,
          notification: { title: payload.title, body: payload.body },
          ...this.dataOf(payload),
        });
        return { outcome: 'accepted' };
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        return {
          outcome: code === 'messaging/invalid-argument' ? 'rejected' : 'unavailable',
          reason: errorReason(error),
        };
      }
    },
    subscribe: async (topic, tokens) => this.membership('subscribeToTopic', topic, tokens),
    unsubscribe: async (topic, tokens) => this.membership('unsubscribeFromTopic', topic, tokens),
  };

  private async membership(
    method: 'subscribeToTopic' | 'unsubscribeFromTopic',
    topic: string,
    tokens: readonly string[],
  ): Promise<TopicMembershipResult> {
    const messaging = await this.client();
    let success = 0;
    let failure = 0;
    // FCM admite hasta 1000 tokens por llamada.
    for (let i = 0; i < tokens.length; i += 1000) {
      const result = await messaging[method](tokens.slice(i, i + 1000), topic);
      success += result.successCount;
      failure += result.failureCount;
    }
    return { success, failure };
  }

  private dataOf(payload: PushPayload): { data?: Record<string, string> } {
    const data: Record<string, string> = {
      ...(payload.link ? { link: payload.link } : {}),
      ...Object.fromEntries(Object.entries(payload.data ?? {}).map(([k, v]) => [k, String(v)])),
    };
    return Object.keys(data).length > 0 ? { data } : {};
  }

  private async client(): Promise<FcmMessaging> {
    if (this.messaging) return this.messaging;
    const raw =
      this.config.credentialsJson ??
      (this.config.credentialsFile ? readFileSync(this.config.credentialsFile, 'utf8') : undefined);
    if (!raw) throw new Error('FCM sin credenciales');
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getMessaging } = await import('firebase-admin/messaging');
    const app = initializeApp(
      { credential: cert(JSON.parse(raw) as Record<string, string>) },
      'konnectere-content',
    );
    this.messaging = getMessaging(app) as FcmMessaging;
    return this.messaging;
  }

  async send(
    payload: PushPayload,
    targets: readonly PushTarget[],
  ): Promise<Record<string, PushTargetOutcome>> {
    let messaging: FcmMessaging;
    try {
      messaging = await this.client();
    } catch {
      return Object.fromEntries(targets.map((t) => [t.id, 'unavailable' as const]));
    }
    const entries = await Promise.all(
      targets.map(async (target): Promise<[string, PushTargetOutcome]> => {
        try {
          await messaging.send({
            token: target.target,
            notification: { title: payload.title, body: payload.body },
            ...this.dataOf(payload),
          });
          return [target.id, 'accepted'];
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          if (typeof code === 'string' && FCM_GONE.has(code)) return [target.id, 'gone'];
          if (code === 'messaging/invalid-argument') return [target.id, 'rejected'];
          return [target.id, 'unavailable'];
        }
      }),
    );
    return Object.fromEntries(entries);
  }
}

/** Push "de mentira" para dev/test: acepta todo y sólo registra cantidades. */
export class LogPushProvider implements PushProvider {
  readonly id = 'log';
  private readonly logger = new Logger('LogPushProvider');

  supports(): boolean {
    return true;
  }

  send(
    payload: PushPayload,
    targets: readonly PushTarget[],
  ): Promise<Record<string, PushTargetOutcome>> {
    this.logger.log(`push a ${targets.length} suscripción(es): "${payload.title.slice(0, 40)}"`);
    return Promise.resolve(Object.fromEntries(targets.map((t) => [t.id, 'accepted' as const])));
  }
}
