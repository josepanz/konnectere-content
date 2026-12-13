import type { AppConfig } from '../config/app-config.js';
import { LogEmailProvider, SmtpEmailProvider } from './email.providers.js';
import { FcmPushProvider, LogPushProvider, WebPushProvider } from './push.providers.js';
import { HttpSmsProvider, LogSmsProvider } from './sms.providers.js';
import type { ProviderCatalog } from './types.js';

/**
 * Providers disponibles. Para agregar uno: implementar la interfaz del canal (`types.ts`),
 * registrarlo aquí bajo un id y listarlo en `EMAIL_PROVIDERS` / `SMS_PROVIDERS` / `PUSH_PROVIDERS`.
 */
export function defaultCatalog(config: AppConfig): ProviderCatalog {
  return {
    email: {
      smtp: () => new SmtpEmailProvider(config.email.smtp, config.email.from),
      log: () => new LogEmailProvider(),
    },
    sms: {
      http: () =>
        new HttpSmsProvider(
          config.sms.http,
          (url, init) => fetch(url, init),
          config.messaging.smsStatus.http,
        ),
      log: () => new LogSmsProvider(),
    },
    push: {
      webpush: () => new WebPushProvider(config.push.vapid),
      fcm: () => new FcmPushProvider(config.push.fcm),
      log: () => new LogPushProvider(),
    },
  };
}
