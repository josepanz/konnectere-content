import type { LayoutInput, TemplateInput } from '../repository/content.repository.js';

export const DEFAULT_LAYOUT: LayoutInput = {
  brandId: 'default',
  name: 'Konnectere',
  headerHtml: '<strong style="font-size:18px">{{brandName}}</strong>',
  footerHtml: 'Este mensaje fue enviado por {{brandName}}. Si no lo esperabas, ignoralo.',
  primaryColor: '#2563eb',
  backgroundColor: '#f4f4f5',
  textColor: '#18181b',
};

/** Plantillas por defecto (genéricas). Placeholders `{{clave}}` escapados según el contexto. */
export const SEED_TEMPLATES: TemplateInput[] = [
  {
    key: 'welcome',
    channel: 'email',
    locale: 'es',
    subject: 'Te damos la bienvenida, {{name}}',
    bodyHtml:
      '<h1>Hola, {{name}}</h1><p>Tu cuenta ya está lista. Podés ingresar desde <a href="{{url}}">{{url}}</a>.</p>',
    bodyText: 'Hola, {{name}}. Tu cuenta ya está lista. Ingresá desde {{url}}.',
  },
  {
    key: 'welcome',
    channel: 'email',
    locale: 'en',
    subject: 'Welcome, {{name}}',
    bodyHtml:
      '<h1>Hello, {{name}}</h1><p>Your account is ready. Sign in at <a href="{{url}}">{{url}}</a>.</p>',
    bodyText: 'Hello, {{name}}. Your account is ready. Sign in at {{url}}.',
  },
  {
    key: 'password-reset',
    channel: 'email',
    locale: 'es',
    subject: 'Restablecer tu contraseña',
    bodyHtml:
      '<p>Recibimos un pedido para restablecer tu contraseña.</p><p><a href="{{url}}">Elegir una contraseña nueva</a></p><p>El enlace vence en {{expiresInMinutes}} minutos. Si no fuiste vos, ignorá este correo.</p>',
    bodyText:
      'Recibimos un pedido para restablecer tu contraseña. Abrí {{url}} (vence en {{expiresInMinutes}} minutos). Si no fuiste vos, ignorá este correo.',
  },
  {
    key: 'password-reset',
    channel: 'email',
    locale: 'en',
    subject: 'Reset your password',
    bodyHtml:
      '<p>We received a request to reset your password.</p><p><a href="{{url}}">Choose a new password</a></p><p>The link expires in {{expiresInMinutes}} minutes. If this was not you, ignore this email.</p>',
    bodyText:
      'We received a request to reset your password. Open {{url}} (expires in {{expiresInMinutes}} minutes). If this was not you, ignore this email.',
  },
  {
    key: 'generic-notice',
    channel: 'email',
    locale: 'es',
    subject: '{{title}}',
    bodyHtml: '<h2>{{title}}</h2><p>{{message}}</p>',
    bodyText: '{{title}}\n\n{{message}}',
  },
  {
    key: 'generic-notice',
    channel: 'inbox',
    locale: 'es',
    subject: '{{title}}',
    bodyText: '{{message}}',
  },
  {
    key: 'generic-notice',
    channel: 'sms',
    locale: 'es',
    bodyText: '{{title}}: {{message}}',
  },
  {
    key: 'generic-notice',
    channel: 'push',
    locale: 'es',
    subject: '{{title}}',
    bodyText: '{{message}}',
  },
];
