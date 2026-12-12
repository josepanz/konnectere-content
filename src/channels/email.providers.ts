import { Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { maskRecipient } from '../common/crypto.js';
import type { AppConfig } from '../config/app-config.js';
import {
  type DeliveryResult,
  type EmailMessage,
  type EmailProvider,
  errorReason,
} from './types.js';

type SmtpConfig = AppConfig['email']['smtp'];

/** Subconjunto de `Transporter` que usamos (facilita los tests). */
export interface MailTransport {
  sendMail(options: Record<string, unknown>): Promise<{ messageId?: string }>;
  verify(): Promise<unknown>;
}

/** Email por SMTP (nodemailer). En dev apunta a Mailpit (`localhost:1025`). */
export class SmtpEmailProvider implements EmailProvider {
  readonly id = 'smtp';
  private readonly transport: MailTransport;

  constructor(
    private readonly smtp: SmtpConfig,
    private readonly defaultFrom: string,
    transport?: MailTransport,
  ) {
    this.transport =
      transport ??
      (createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass ?? '' } } : {}),
      }) as Transporter as MailTransport);
  }

  async send(message: EmailMessage): Promise<DeliveryResult> {
    try {
      const info = await this.transport.sendMail({
        from: message.from ?? this.defaultFrom,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
      return {
        outcome: 'accepted',
        ...(info.messageId ? { providerMessageId: info.messageId } : {}),
      };
    } catch (error) {
      const code = (error as { responseCode?: number; code?: string }).responseCode;
      const name = (error as { code?: string }).code;
      // 5xx del servidor o destinatario inválido: definitivo. El resto (conexión, 4xx): transitorio.
      const permanent = (typeof code === 'number' && code >= 500) || name === 'EENVELOPE';
      return { outcome: permanent ? 'rejected' : 'unavailable', reason: errorReason(error) };
    }
  }

  async verify(): Promise<void> {
    await this.transport.verify();
  }
}

/** Email "de mentira" para dev/test: no envía, sólo registra el destinatario enmascarado. */
export class LogEmailProvider implements EmailProvider {
  readonly id = 'log';
  private readonly logger = new Logger('LogEmailProvider');

  send(message: EmailMessage): Promise<DeliveryResult> {
    this.logger.log(
      `email a ${maskRecipient(message.to)} (asunto de ${message.subject.length} caracteres)`,
    );
    return Promise.resolve({ outcome: 'accepted', providerMessageId: `log-${randomUUID()}` });
  }
}
