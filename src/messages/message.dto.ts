import { z } from 'zod';

const noLineBreaks = (value: string) => !/[\r\n]/.test(value);
const actionLabel = z
  .string()
  .min(1)
  .max(40)
  .refine(noLineBreaks, 'no puede contener saltos de línea');
const idList = z.array(z.string().min(1).max(128)).min(1).max(1000);

export const SEVERITIES = ['info', 'success', 'warning', 'error'] as const;

const sendMessageObject = z
  .object({
    channel: z.enum(['email', 'sms', 'push', 'inbox']),
    to: z.string().min(3).max(320).optional(),
    userIds: idList.optional(),
    /** Sólo inbox/push: destinatarios = usuarios vistos con este permiso. */
    permission: z.string().min(3).max(128).optional(),
    template: z.string().min(1).max(100).optional(),
    templateData: z.record(z.string(), z.unknown()).optional(),
    locale: z.string().min(2).max(10).optional(),
    subject: z
      .string()
      .min(1)
      .max(998)
      .refine(noLineBreaks, 'no puede contener saltos de línea')
      .optional(),
    /** Cuerpo HTML (email) o texto (inbox/push). Sin plantilla NO se escapa: es responsabilidad del emisor. */
    body: z.string().min(1).max(200_000).optional(),
    text: z.string().min(1).max(20_000).optional(),
    brandId: z.string().min(1).max(64).optional(),
    category: z.string().min(1).max(64).optional(),
    severity: z.enum(SEVERITIES).optional(),
    link: z.string().max(2000).optional(),
    /** Botón de acción de la notificación (la URL se valida contra `ACTION_URL_ALLOWED_HOSTS`). */
    actionLabel: actionLabel.optional(),
    actionUrl: z.string().min(1).max(2000).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    contentPolicy: z.enum(['NONE', 'AUDIT']).optional(),
  })
  .strict();

type MessageInput = z.infer<typeof sendMessageObject>;
type ReportIssue = (message: string, path: string) => void;

function checkEmail(value: MessageInput, issue: ReportIssue): void {
  if (!value.to || !z.email().safeParse(value.to).success) issue('email destino inválido', 'to');
  if (!value.template && (!value.subject || !(value.body ?? value.text))) {
    issue('email directo requiere `subject` y `body` o `text`', 'subject');
  }
}

function checkSms(value: MessageInput, issue: ReportIssue): void {
  if (!value.to || !/^\+?[0-9][0-9 ()-]{5,24}$/.test(value.to))
    issue('teléfono destino inválido', 'to');
  if (!value.template && !value.text) issue('sms directo requiere `text`', 'text');
}

function checkPushOrInbox(value: MessageInput, issue: ReportIssue): void {
  if (!value.userIds && !value.permission) issue('requiere `userIds` o `permission`', 'userIds');
  if (value.userIds && value.permission)
    issue('use `userIds` o `permission`, no ambos', 'permission');
  if (!value.template && (!value.subject || !(value.text ?? value.body))) {
    issue('requiere `subject` (título) y `text` o `body`', 'subject');
  }
}

function checkActionPair(value: MessageInput, issue: ReportIssue): void {
  if (!!value.actionLabel !== !!value.actionUrl) {
    issue('`actionLabel` y `actionUrl` deben indicarse juntos', 'actionUrl');
  }
}

function checkMessage(value: MessageInput, issue: ReportIssue): void {
  const direct =
    value.subject !== undefined || value.body !== undefined || value.text !== undefined;
  checkActionPair(value, issue);
  if (value.template && direct) issue('use `template` o contenido directo, no ambos', 'template');
  if (!value.template && !direct) issue('falta `template` o contenido directo', 'template');
  if (value.channel === 'email') checkEmail(value, issue);
  if (value.channel === 'sms') checkSms(value, issue);
  if (value.channel === 'push' || value.channel === 'inbox') checkPushOrInbox(value, issue);
  if (
    (value.channel === 'email' || value.channel === 'sms') &&
    (value.userIds || value.permission)
  ) {
    issue('email/sms usan `to`', 'to');
  }
}

/** Cuerpo de `POST /internal/messages`. */
export const sendMessageSchema = sendMessageObject.superRefine((value, ctx) =>
  checkMessage(value, (message, path) => ctx.addIssue({ code: 'custom', message, path: [path] })),
);

export type SendMessageRequest = z.infer<typeof sendMessageSchema>;

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

/** Cuerpo de `POST /internal/notifications/broadcast` y `/admin/notifications/broadcast`. */
export const broadcastSchema = z
  .object({
    title: z.string().min(1).max(200).refine(noLineBreaks, 'no puede contener saltos de línea'),
    body: z.string().min(1).max(5000),
    category: z.string().min(1).max(64).optional(),
    severity: z.enum(SEVERITIES).optional(),
    link: z.string().max(2000).optional(),
    actionLabel: actionLabel.optional(),
    actionUrl: z.string().min(1).max(2000).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    userIds: idList.optional(),
    permission: z.string().min(3).max(128).optional(),
    contentPolicy: z.enum(['NONE', 'AUDIT']).optional(),
  })
  .strict()
  .refine((v) => (v.userIds ? 1 : 0) + (v.permission ? 1 : 0) === 1, {
    message: 'indicar exactamente uno de `userIds` o `permission`',
    path: ['userIds'],
  });

export type BroadcastRequest = z.infer<typeof broadcastSchema>;

export const messageQuerySchema = z.object({
  status: z.enum(['PENDING', 'ACCEPTED', 'REJECTED', 'UNAVAILABLE']).optional(),
  channel: z.enum(['email', 'sms', 'push', 'inbox']).optional(),
  sourceService: z.string().min(1).max(64).optional(),
  /** Filtra por `userReference` (quién originó el mensaje). */
  reference: z.string().min(1).max(128).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export interface MessageResult {
  id: string;
  channel: string;
  status: string;
  provider: string | null;
  /** `true` si lo atendió el proveedor `log`: quedó en el ledger pero no salió a nadie. */
  simulated: boolean;
  idempotencyKey: string;
  error: string | null;
  /** `true` si la respuesta repite un envío anterior con la misma `Idempotency-Key`. */
  replayed: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Respuesta de un broadcast: el mensaje del ledger más la cantidad de destinatarios resueltos. */
export interface BroadcastResult extends MessageResult {
  recipients: number;
}

/** Un broadcast es un mensaje `inbox` (hereda ledger, idempotencia y auditoría). */
export function broadcastToRequest(input: BroadcastRequest): SendMessageRequest {
  return {
    channel: 'inbox',
    subject: input.title,
    text: input.body,
    ...(input.category ? { category: input.category } : {}),
    ...(input.severity ? { severity: input.severity } : {}),
    ...(input.link ? { link: input.link } : {}),
    ...(input.actionLabel ? { actionLabel: input.actionLabel } : {}),
    ...(input.actionUrl ? { actionUrl: input.actionUrl } : {}),
    ...(input.data ? { data: input.data } : {}),
    ...(input.userIds ? { userIds: input.userIds } : {}),
    ...(input.permission ? { permission: input.permission } : {}),
    ...(input.contentPolicy ? { contentPolicy: input.contentPolicy } : {}),
  };
}
