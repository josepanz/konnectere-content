import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { maskRecipient } from '../common/crypto.js';
import type { AppConfig } from '../config/app-config.js';
import {
  type DeliveryResult,
  errorReason,
  type SmsDeliveryStatus,
  type SmsMessage,
  type SmsProvider,
} from './types.js';

type HttpSmsConfig = AppConfig['sms']['http'];
type HttpSmsStatusConfig = AppConfig['messaging']['smsStatus']['http'];
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Sustituye `{to}`/`{text}` dentro de los strings del JSON (los valores nunca rompen la estructura). */
export function fillTemplate(template: unknown, values: { to: string; text: string }): unknown {
  if (typeof template === 'string') {
    return template.replaceAll('{to}', () => values.to).replaceAll('{text}', () => values.text);
  }
  if (Array.isArray(template)) return template.map((item) => fillTemplate(item, values));
  if (template !== null && typeof template === 'object') {
    return Object.fromEntries(
      Object.entries(template).map(([key, value]) => [key, fillTemplate(value, values)]),
    );
  }
  return template;
}

export function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split('.').filter(Boolean)) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * SMS por un endpoint HTTP genérico: URL, método, headers y plantilla JSON de body configurables
 * (`SMS_HTTP_*`). 2xx = aceptado; 4xx (salvo 408/429) = rechazado; el resto = no disponible.
 */
/** Clasifica el valor de estado del proveedor; lo que no es entregado ni fallido se considera pendiente. */
export function classifySmsStatus(
  value: unknown,
  config: Pick<HttpSmsStatusConfig, 'delivered' | 'failed'>,
): SmsDeliveryStatus {
  if (typeof value !== 'string' && typeof value !== 'number') return 'unknown';
  const text = String(value);
  if (config.delivered.includes(text)) return 'delivered';
  if (config.failed.includes(text)) return 'failed';
  return 'pending';
}

export class HttpSmsProvider implements SmsProvider {
  readonly id = 'http';

  constructor(
    private readonly config: HttpSmsConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly statusConfig: HttpSmsStatusConfig = {
      path: 'status',
      delivered: [],
      failed: [],
    },
  ) {}

  /**
   * Consulta de estado (`SMS_HTTP_STATUS_URL` con `{id}`); `SMS_HTTP_STATUS_PATH` ubica el valor en la respuesta y
   * `SMS_HTTP_STATUS_DELIVERED` / `_FAILED` lo clasifican. Sin URL configurada devuelve `unknown`.
   */
  async status(providerMessageId: string): Promise<SmsDeliveryStatus> {
    const template = this.statusConfig.url;
    if (!template) return 'unknown';
    try {
      const response = await this.fetchImpl(
        template.replaceAll('{id}', encodeURIComponent(providerMessageId)),
        {
          method: 'GET',
          headers: this.config.headers,
          signal: AbortSignal.timeout(this.config.timeoutMs),
        },
      );
      if (!response.ok) return 'unknown';
      const value = readPath(await response.json().catch(() => undefined), this.statusConfig.path);
      return classifySmsStatus(value, this.statusConfig);
    } catch {
      return 'unknown';
    }
  }

  async send(message: SmsMessage): Promise<DeliveryResult> {
    if (!this.config.url) return { outcome: 'unavailable', reason: 'SMS_HTTP_URL no configurada' };
    try {
      const response = await this.fetchImpl(this.config.url, {
        method: this.config.method,
        headers: { 'content-type': 'application/json', ...this.config.headers },
        body: JSON.stringify(fillTemplate(this.config.bodyTemplate, message)),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      if (response.ok) {
        const parsed: unknown = await response.json().catch(() => undefined);
        const id = readPath(parsed, this.config.idPath);
        return {
          outcome: 'accepted',
          ...(typeof id === 'string' || typeof id === 'number'
            ? { providerMessageId: String(id) }
            : {}),
        };
      }
      const permanent =
        response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
      return { outcome: permanent ? 'rejected' : 'unavailable', reason: `HTTP ${response.status}` };
    } catch (error) {
      return { outcome: 'unavailable', reason: errorReason(error) };
    }
  }
}

export class LogSmsProvider implements SmsProvider {
  readonly id = 'log';
  private readonly logger = new Logger('LogSmsProvider');

  send(message: SmsMessage): Promise<DeliveryResult> {
    this.logger.log(`sms a ${maskRecipient(message.to)} (${message.text.length} caracteres)`);
    return Promise.resolve({ outcome: 'accepted', providerMessageId: `log-${randomUUID()}` });
  }
}
