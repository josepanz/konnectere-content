import type { PushSubscriptionJson } from '@konnectere/contracts';

export type ChannelName = 'email' | 'sms' | 'push' | 'inbox';

/** Resultado de un intento de entrega. `rejected` = definitivo (no reintentar); `unavailable` = transitorio. */
export interface DeliveryResult {
  outcome: 'accepted' | 'rejected' | 'unavailable';
  providerMessageId?: string;
  reason?: string;
}

export interface EmailMessage {
  to: string;
  from?: string;
  subject: string;
  html?: string;
  text: string;
}

export interface EmailProvider {
  readonly id: string;
  send(message: EmailMessage): Promise<DeliveryResult>;
  /** Verifica conectividad (readiness opcional). */
  verify?(): Promise<void>;
}

export interface SmsMessage {
  to: string;
  text: string;
}

/** Estado de entrega informado por el proveedor de SMS. */
export type SmsDeliveryStatus = 'delivered' | 'failed' | 'pending' | 'unknown';

export interface SmsProvider {
  readonly id: string;
  send(message: SmsMessage): Promise<DeliveryResult>;
  /** Consulta el estado de entrega por el id del proveedor (opcional: sin esto sólo sirve el webhook). */
  status?(providerMessageId: string): Promise<SmsDeliveryStatus>;
}

export interface PushPayload {
  title: string;
  body: string;
  link?: string;
  data?: Record<string, unknown>;
}

export interface PushTarget {
  id: string;
  kind: 'webpush' | 'fcm';
  /** Endpoint (webpush) o token (fcm). */
  target: string;
  subscription?: PushSubscriptionJson;
}

/** `gone` = la suscripción ya no existe (404/410 o token inválido) y debe eliminarse. */
export type PushTargetOutcome = 'accepted' | 'rejected' | 'unavailable' | 'gone';

/** Resultado de (des)suscribir tokens a un tópico. */
export interface TopicMembershipResult {
  success: number;
  failure: number;
}

/** Capacidad opcional de un proveedor push: mensajería por tópicos (FCM). */
export interface PushTopics {
  sendToTopic(topic: string, payload: PushPayload): Promise<DeliveryResult>;
  subscribe(topic: string, tokens: readonly string[]): Promise<TopicMembershipResult>;
  unsubscribe(topic: string, tokens: readonly string[]): Promise<TopicMembershipResult>;
}

export interface PushProvider {
  readonly id: string;
  /** Presente sólo en proveedores con tópicos. */
  readonly topics?: PushTopics;
  supports(kind: PushTarget['kind']): boolean;
  /** Resultado por `PushTarget.id`. */
  send(
    payload: PushPayload,
    targets: readonly PushTarget[],
  ): Promise<Record<string, PushTargetOutcome>>;
}

export type ProviderFactory<P> = () => P;

/** Catálogo de providers disponibles por canal; `*_PROVIDERS` elige y ordena (fallback). */
export interface ProviderCatalog {
  email: Record<string, ProviderFactory<EmailProvider>>;
  sms: Record<string, ProviderFactory<SmsProvider>>;
  push: Record<string, ProviderFactory<PushProvider>>;
}

export const PROVIDER_CATALOG = Symbol('PROVIDER_CATALOG');

/** Acorta y limpia un error para guardarlo en el ledger (sin saltos de línea ni exceso de largo). */
export function errorReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').slice(0, 300);
}
