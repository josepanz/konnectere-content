import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig, ConfigError } from '../config/app-config.js';
import {
  type DeliveryResult,
  type EmailProvider,
  errorReason,
  PROVIDER_CATALOG,
  type ProviderCatalog,
  type PushProvider,
  type PushPayload,
  type PushTarget,
  type PushTopics,
  type PushTargetOutcome,
  type SmsProvider,
} from './types.js';

function build<P>(channel: string, ids: readonly string[], catalog: Record<string, () => P>): P[] {
  return ids.map((id) => {
    const factory = catalog[id];
    if (!factory) {
      throw new ConfigError(
        `Provider ${channel} desconocido: "${id}" (disponibles: ${Object.keys(catalog).join(', ')})`,
      );
    }
    return factory();
  });
}

/**
 * Cadenas ordenadas de providers por canal (primero = preferido, el resto = fallback),
 * armadas desde `EMAIL_PROVIDERS`, `SMS_PROVIDERS` y `PUSH_PROVIDERS`.
 */
@Injectable()
export class ChannelRegistry {
  readonly email: EmailProvider[];
  readonly sms: SmsProvider[];
  readonly push: PushProvider[];

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(PROVIDER_CATALOG) catalog: ProviderCatalog,
  ) {
    this.email = build('email', config.email.providers, catalog.email);
    this.sms = build('sms', config.sms.providers, catalog.sms);
    this.push = build('push', config.push.providers, catalog.push);
  }

  /** Primer proveedor push con tópicos (FCM); `undefined` si no hay ninguno configurado. */
  get topics(): PushTopics | undefined {
    return this.push.find((p) => p.topics)?.topics;
  }

  /** Proveedor SMS por id (para consultar el estado de entrega). */
  smsProvider(id: string | null): SmsProvider | undefined {
    return id ? this.sms.find((p) => p.id === id) : undefined;
  }
}

export interface ChainOutcome {
  result: DeliveryResult;
  /** Provider que dio el resultado final. */
  provider?: string;
}

/**
 * Recorre la cadena: `accepted` o `rejected` cortan (un rechazo definitivo no mejora con otro provider);
 * `unavailable` (o una excepción) pasa al siguiente. Cadena vacía o agotada => `unavailable`.
 */
export async function deliverWithFallback<P extends { id: string }>(
  chain: readonly P[],
  send: (provider: P) => Promise<DeliveryResult>,
): Promise<ChainOutcome> {
  let last: ChainOutcome = { result: { outcome: 'unavailable', reason: 'no_provider_configured' } };
  for (const provider of chain) {
    let result: DeliveryResult;
    try {
      result = await send(provider);
    } catch (error) {
      result = { outcome: 'unavailable', reason: errorReason(error) };
    }
    last = { result, provider: provider.id };
    if (result.outcome !== 'unavailable') return last;
  }
  return last;
}

export interface PushOutcome {
  accepted: number;
  rejected: number;
  unavailable: number;
  /** Ids de suscripciones a eliminar. */
  gone: string[];
  /** Último provider que intervino. */
  provider?: string;
  /** Providers que entregaron al menos una suscripción. */
  delivered: string[];
}

/** Cada suscripción va al primer provider de la cadena que soporte su tipo; los `unavailable` pasan al siguiente. */
export async function deliverPush(
  chain: readonly PushProvider[],
  payload: PushPayload,
  targets: readonly PushTarget[],
): Promise<PushOutcome> {
  const outcome: PushOutcome = {
    accepted: 0,
    rejected: 0,
    unavailable: 0,
    gone: [],
    delivered: [],
  };
  let pending = [...targets];
  for (const provider of chain) {
    const mine = pending.filter((t) => provider.supports(t.kind));
    if (mine.length === 0) continue;
    outcome.provider = provider.id;
    let results: Record<string, PushTargetOutcome>;
    try {
      results = await provider.send(payload, mine);
    } catch {
      results = Object.fromEntries(mine.map((t) => [t.id, 'unavailable' as const]));
    }
    const retry: PushTarget[] = [];
    let delivered = false;
    for (const target of mine) {
      const result = results[target.id] ?? 'unavailable';
      if (result === 'accepted') {
        outcome.accepted += 1;
        delivered = true;
      } else if (result === 'rejected') outcome.rejected += 1;
      else if (result === 'gone') outcome.gone.push(target.id);
      else retry.push(target);
    }
    if (delivered) outcome.delivered.push(provider.id);
    pending = [...pending.filter((t) => !mine.includes(t)), ...retry];
  }
  outcome.unavailable = pending.length;
  return outcome;
}
