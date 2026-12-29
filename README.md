# konnectere-content

[![CI](https://github.com/konnectere/konnectere-content/actions/workflows/ci.yml/badge.svg)](https://github.com/konnectere/konnectere-content/actions/workflows/ci.yml)
[![Release](https://github.com/konnectere/konnectere-content/actions/workflows/release.yml/badge.svg)](https://github.com/konnectere/konnectere-content/actions/workflows/release.yml)
![node](https://img.shields.io/badge/node-%3E%3D24-339933)
![license](https://img.shields.io/badge/license-MIT-blue)

Servicio de **comunicaciones** y **centro de notificaciones** del ecosistema Konnectere. Es a la vez:

1. **BFF del centro de notificaciones del shell**: notificaciones por usuario, contador, tiempo real (SSE) y
   suscripciones push. Autentica con la sesión de `@konnectere/bff-kit` (cookie `knx_sid` + CSRF).
2. **API M2M interna** para que otros servicios envíen email, SMS, push o notificaciones, con plantillas, ledger
   auditable e idempotencia. Autentica con API keys (`X-Api-Key`).

NestJS 12 · Node 24 · TypeScript 7 · Prisma 7 (Postgres) · nodemailer · web-push · pino · Swagger.
Prefijo global: `/api/content/v1` · puerto `3004` · errores `application/problem+json` · correlación `X-Request-Id`.
Decisión de diseño: [ADR 0010](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0010-servicio-de-contenido-y-notificaciones.md).

> **Guía técnica completa** (endpoints, configuración, implementación, diagramas y troubleshooting): [`docs/guide/README.md`](./docs/guide/README.md).

## Diagrama

```mermaid
flowchart LR
  Shell["shell (browser)"] -->|"cookie knx_sid + CSRF<br/>GET /notifications/me, SSE"| Me["MeNotificationsController<br/>PushController"]
  Admin["content-web (admin)"] -->|"sesión + permisos content:*"| Adm["Admin controllers"]
  Bffs["crm-bff · admin-bff · auth-bff"] -->|"X-Api-Key + Idempotency-Key"| Int["InternalController"]
  Int --> MS["MessageService<br/>(idempotencia + ledger)"]
  Adm --> MS
  MS --> TS["TemplateService<br/>(plantillas + layouts, {{clave}} escapado)"]
  MS --> CR["ChannelRegistry<br/>(cadena de providers con fallback)"]
  CR --> Em["email: smtp · log"]
  CR --> Sm["sms: http · log"]
  CR --> Pu["push: webpush · fcm · log"]
  MS --> NS["NotificationService<br/>(inbox)"]
  Me --> NS
  NS --> Hub["StreamHub (SSE)"]
  Hub <-->|"pub/sub"| Redis[("Redis")]
  MS --> Repo[("Postgres<br/>message · notification · template · layout · push_subscription")]
  Purge["PurgeService (cron + advisory lock)"] --> Repo
```

## Canales y providers

Cada canal tiene una **cadena ordenada de providers** (`EMAIL_PROVIDERS`, `SMS_PROVIDERS`, `PUSH_PROVIDERS`). El primero
que **acepta** gana; un **rechazo definitivo** (destinatario inválido, 4xx) corta la cadena; un fallo **transitorio**
pasa al siguiente (fallback). El ledger guarda qué provider entregó.

| Canal   | Providers                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `email` | `smtp` (nodemailer; en dev, Mailpit en `localhost:1025`), `log`                                                                                  |
| `sms`   | `http` genérico (URL, método, headers y plantilla de body JSON con `{to}`/`{text}`, ruta del id en la respuesta), `log`                          |
| `push`  | `webpush` (VAPID), `fcm` (opcional: `firebase-admin` es una `optionalDependency` que la imagen por defecto NO trae; ver "Imagen con FCM"), `log` |
| `inbox` | Centro de notificaciones (siempre activo): persiste y emite por SSE                                                                              |

Resultados del ledger: `PENDING` (en curso), `ACCEPTED`, `REJECTED` (definitivo), `UNAVAILABLE` (transitorio; el mismo
`Idempotency-Key` reintenta la entrega sobre el mismo registro; también un `PENDING` más viejo que
`MESSAGE_PENDING_RETRY_SECONDS`). `simulated: true` = lo atendió el proveedor `log` (no salió a nadie).

### Agregar un provider

1. Implementar la interfaz del canal en `src/channels/types.ts` (`EmailProvider`, `SmsProvider` o `PushProvider`):
   `send(...)` devuelve `accepted | rejected | unavailable` (push: por suscripción, incluye `gone` para borrarla).
2. Registrarlo en `src/channels/catalog.ts` bajo un id (`ses: () => new SesEmailProvider(config.email.ses)`) y agregar
   su configuración en `src/config/app-config.ts`.
3. Habilitarlo: `EMAIL_PROVIDERS=ses,smtp` (el orden es el del fallback). Un id desconocido falla el arranque con un
   mensaje claro.
4. Tests: el provider con su cliente inyectado (ver `src/channels/channels.test.ts`).

## Plantillas

Tabla `template` (`key`, `channel`, `locale`, `subject`, `bodyHtml`, `bodyText`, `version`, `active`) y `layout` por marca
(`brandId`: cabecera/pie HTML y colores). Render con placeholders `{{clave}}` (admite `{{a.b}}`) **escapados por contexto**:
HTML-escape en el cuerpo HTML, CR/LF **prohibido** en el asunto (inyección de cabeceras), texto plano sin escape. Una clave
faltante es un 422 (no se envían correos a medias). Se busca la versión activa más alta por `key+canal+locale`, con
fallback a `DEFAULT_LOCALE`. Plantillas sembradas al arrancar (`SEED_DEFAULT_TEMPLATES`): `welcome`, `password-reset`,
`generic-notice` (es/en) y el layout `default`.

## Endpoints

Base: `/api/content/v1`. Errores `application/problem+json`.

### Usuario final (sesión `knx_sid`; mutaciones con `Origin` permitido y `X-CSRF-Token`)

Contrato exacto de `@konnectere/contracts` (`NOTIFICATION_ROUTES`).

| Método y ruta                                              | Respuesta                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /notifications/me?cursor&limit&unread=true`           | `NotificationPage { items, nextCursor }` (más nuevas primero, `limit` 1-100)         |
| `GET /notifications/me/unread-count`                       | `{ count }`                                                                          |
| `POST /notifications/me/:id/read`                          | 204                                                                                  |
| `POST /notifications/me/read-all`                          | 204                                                                                  |
| `DELETE /notifications/me/:id`                             | 204                                                                                  |
| `GET /notifications/me/stream`                             | SSE: `notification.created`, `notification.read`, `unread-count`; `: ping` cada 25 s |
| `POST /push/subscriptions` `{kind, token?, subscription?}` | 201 `{id, kind}` (webpush: endpoint https público; fcm: token)                       |
| `DELETE /push/subscriptions/:id`                           | 204                                                                                  |
| `GET /push/vapid-public-key`                               | `{ key: string \| null }`                                                            |

El stream cierra al vencer la sesión y limita las conexiones por usuario (`SSE_MAX_CONNECTIONS_PER_USER`, 429 al exceder).

### API interna M2M (`X-Api-Key`)

| Método y ruta                            | Descripción                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /internal/messages`                | `{ channel: email\|sms\|push\|inbox, to \| userIds \| permission, template?+templateData?+locale? \| subject/body/text, brandId?, category?, severity?, link?, data?, contentPolicy? }` |
| `POST /internal/notifications/broadcast` | `{ title, body, category?, severity?, link?, data?, userIds \| permission }` (un `inbox` con ledger)                                                                                    |

Cabeceras: `Idempotency-Key` (**obligatoria**, 8-128 caracteres), `X-Source-Service`, `X-User-Reference`, `X-Request-Id`.
Respuesta `{ id, channel, status, provider, simulated, idempotencyKey, error, replayed, createdAt, updatedAt }`: **201** al crear,
**200** al repetir (mismo contenido), **409** si la clave se reutiliza con contenido distinto. La clave es única **por
servicio llamador** (la identidad sale de la API key, no de `X-Source-Service`, que sólo etiqueta).
El broadcast (interno y admin) responde además `recipients` (cantidad de usuarios resueltos). `reference` en `GET /admin/messages` filtra por `X-User-Reference` (con índice).
`permission` envía a los usuarios que ya usaron el servicio con ese permiso (o `platform:admin`).

`contentPolicy`: `NONE` (por defecto: sólo hash y metadatos) o `AUDIT` (contenido cifrado AES-256-GCM con `keyId`, vence a
los `CONTENT_AUDIT_RETENTION_DAYS` y lo borra la purga programada). Los destinatarios se guardan enmascarados.

### Admin (sesión + permisos; mutaciones con CSRF)

| Ruta                                                                                                                           | Permiso                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `GET /admin/templates`, `GET /admin/templates/:id`                                                                             | `content:templates.read`                                                    |
| `POST /admin/templates`, `PUT/DELETE /admin/templates/:id`                                                                     | `content:templates.write`                                                   |
| `POST /admin/templates/:key/preview` `{channel?, locale?, brandId?, data}`                                                     | `content:templates.read`                                                    |
| `POST /admin/templates/preview` `{channel?, locale?, brandId?, subject?, html?, text?, templateData?}` (borrador, no persiste) | `content:templates.read`                                                    |
| `GET /admin/layouts`; `POST/PUT/DELETE /admin/layouts[/:id]`                                                                   | `content:templates.read` / `content:templates.write`                        |
| `GET /admin/messages?status&channel&sourceService&reference&from&to&cursor&limit`                                              | `content:messages.read`                                                     |
| `GET /admin/messages/:id` (contenido descifrado sólo con AUDIT)                                                                | `content:messages.read` + `content:messages.read-content` para el contenido |
| `POST /admin/notifications/broadcast`                                                                                          | `content:notifications.send`                                                |

`platform:admin` satisface cualquiera. Los client roles `content:*` ya están en el realm de dev del platform.

### Otros

`GET /health` (liveness) · `GET /health/ready` (Postgres, Redis si hay, SMTP si `HEALTH_SMTP_VERIFY=true`) ·
`GET /docs` (Swagger, `SWAGGER_ENABLED`).

## Tiempo real (SSE) y réplicas

Los eventos se publican por **Redis pub/sub** (`REDIS_URL`) y cada réplica los reparte a sus conexiones SSE: una
notificación creada en cualquier réplica llega al usuario sin importar a cuál esté conectado. Con
`SESSION_STRATEGY=jwt` **y sin Redis**, el SSE es **local por instancia** (sólo los eventos generados en el mismo pod
llegan en vivo; el cliente ve el resto al refrescar la lista). En k8s el ingress ya trae `proxy-buffering off` y timeouts
largos (`k8s/base/ingress.yaml`).

## Variables de entorno

Ver `.env.template` (copiar a `.env`).

| Grupo                  | Variables                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Servidor               | `NODE_ENV`, `PORT` (3004), `LOG_LEVEL`, `TRUST_PROXY`, `SWAGGER_ENABLED`                                                                                                                                                                                                                                                                                     |
| Datos                  | `DATABASE_URL`                                                                                                                                                                                                                                                                                                                                               |
| Sesión                 | `SESSION_STRATEGY` (`redis`\|`jwt`), `REDIS_URL`, `SESSION_JWT_KEYS`, `SESSION_JWT_ACTIVE_KID`, `SESSION_JWT_MAX_BYTES` (deben coincidir con auth-bff)                                                                                                                                                                                                       |
| M2M                    | `SERVICE_API_KEYS` (`id:sha256hex,...`)                                                                                                                                                                                                                                                                                                                      |
| Auditoría              | `CONTENT_ENCRYPTION_KEYS` (`keyId:base64-32B,...`), `CONTENT_ENCRYPTION_ACTIVE_KEY_ID`, `CONTENT_AUDIT_RETENTION_DAYS` (30)                                                                                                                                                                                                                                  |
| Notificaciones y purga | `NOTIFICATION_READ_RETENTION_DAYS` (90), `PURGE_ENABLED`, `PURGE_CRON` (`0 3 * * *`), `SSE_MAX_CONNECTIONS_PER_USER` (5), `DEFAULT_LOCALE`, `DEFAULT_BRAND_ID`, `SEED_DEFAULT_TEMPLATES` (`true` en dev/test, `false` en production), `MESSAGE_PENDING_RETRY_SECONDS` (120), `ALLOW_LOG_PROVIDERS` (false; en production un canal sólo con `log` no arranca) |
| Rate limit             | `RATE_LIMIT_TTL_SECONDS`, `RATE_LIMIT_MAX` (por IP; la API interna no se limita)                                                                                                                                                                                                                                                                             |
| Email                  | `EMAIL_PROVIDERS`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `HEALTH_SMTP_VERIFY`                                                                                                                                                                                                                                     |
| SMS                    | `SMS_PROVIDERS`, `SMS_HTTP_URL`, `SMS_HTTP_METHOD`, `SMS_HTTP_HEADERS`, `SMS_HTTP_BODY_TEMPLATE`, `SMS_HTTP_ID_PATH`, `SMS_HTTP_TIMEOUT_MS`                                                                                                                                                                                                                  |
| Push                   | `PUSH_PROVIDERS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `FCM_CREDENTIALS_JSON`, `FCM_CREDENTIALS_FILE`                                                                                                                                                                                                                                   |

Generar una API key y su hash: `KEY=$(openssl rand -hex 32); printf '%s' "$KEY" | sha256sum` (el llamador envía `KEY`;
el servicio sólo guarda el hash). Claves de cifrado y de sesión: `openssl rand -base64 32`. VAPID: `pnpm exec web-push generate-vapid-keys`.

## Desarrollo

```bash
# 1) infraestructura (Postgres, Redis, Mailpit) del platform
docker compose -f ../konnectere-platform/compose/docker-compose.yml --profile infra --profile mail up -d
# (si el volumen de Postgres ya existía: CREATE DATABASE konnectere_content)

# 2) token para instalar los paquetes privados (no se guarda en disco)
env "npm_config_//npm.pkg.github.com/:_authToken=$(gh auth token)" pnpm install    # bash
# PowerShell: ${env:npm_config_//npm.pkg.github.com/:_authToken} = (gh auth token); pnpm install

cp .env.template .env
pnpm db:migrate:dev          # aplica la migración
pnpm dev                     # http://localhost:3004/api/content/v1/docs
```

Prueba rápida del correo (llega a Mailpit, <http://localhost:8025>):

```bash
curl -X POST http://localhost:3004/api/content/v1/internal/messages \
  -H 'X-Api-Key: dev-only-content-api-key' -H 'Idempotency-Key: demo-0001-welcome' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"email","to":"ana@example.test","template":"welcome","templateData":{"name":"Ana","url":"http://localhost:5173"}}'
```

Scripts: `pnpm lint` · `pnpm typecheck` · `pnpm test` (unit + e2e + cobertura ≥ 80 %) · `pnpm test:integration` (con
`TEST_DATABASE_URL`, contra Postgres real) · `pnpm build` · `pnpm db:migrate`.

Docker: dos targets ([ADR 0013](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0013-migraciones-como-job-e-imagen-minima.md)). `runtime` (por defecto) es la app, **sin** la CLI de Prisma y sin migrar al arrancar; `migrate` corre `prisma migrate deploy`.
CI publica ambas (`ghcr.io/konnectere/konnectere-content` y `-migrate`, mismos tags); en k8s la migración es un Job
(`k8s/components/migrate`) que `deploy.yml` espera antes del rollout.

```bash
docker build --secret id=npm_token,env=NPM_TOKEN -t konnectere-content:local .
docker build --secret id=npm_token,env=NPM_TOKEN --target migrate -t konnectere-content-migrate:local .
docker compose --profile content up -d   # desde el compose del platform: content-migrate y luego la app
```

### Imagen con FCM

`firebase-admin` (FCM) pesa cientos de MB, así que es una `optionalDependency` y la imagen por defecto se construye
**sin** ella (`--build-arg WITH_FCM=false`). Si `PUSH_PROVIDERS` incluye `fcm` y el paquete no está instalado, el
servicio falla al arrancar con un mensaje claro. Para una imagen con FCM:

```bash
docker build --secret id=npm_token,env=NPM_TOKEN --build-arg WITH_FCM=true -t konnectere-content:<version>-fcm .
```

(las imágenes que publica CI son las livianas; la variante `-fcm` se construye a demanda con el comando anterior).

## Observabilidad (OpenTelemetry, opcional)

`TelemetryModule` de bff-kit está conectado en `AppModule` y **apagado por defecto**: sin `OTEL_ENABLED=true` no se carga
ningún paquete de OpenTelemetry. La configuración se lee del `env` de la app (el que recibe `createApp`), así cada BFF
alojado en un mismo proceso decide por su cuenta; el SDK es uno por proceso.

- Encender: `OTEL_ENABLED=true`, `OTEL_EXPORTER_OTLP_ENDPOINT` (OTLP/HTTP, default `http://localhost:4318`) y, para
  instrumentar módulos ESM, `NODE_OPTIONS="--import @konnectere/bff-kit/telemetry/register"`. Variables comentadas en
  [`.env.template`](./.env.template). `OTEL_SERVICE_NAME` por defecto: `content`.
- Paquetes: `@opentelemetry/*` y `@prisma/instrumentation` son `optionalDependencies` (se instalan con `pnpm install`).
  La imagen Docker no las incluye salvo `--build-arg WITH_OTEL=true` (que, igual que `WITH_FCM`, instala todas las
  opcionales).
- Logs: cada línea de pino lleva `traceId`/`spanId` dentro de un request trazado, y `X-Request-Id` usa el traceId si el
  cliente no mandó uno.

Guía completa (variables, visor local con Jaeger, flujo de punta a punta):
[konnectere-platform/docs/guide/observabilidad.md](https://github.com/konnectere/konnectere-platform/blob/develop/docs/guide/observabilidad.md).

## Seguridad

- La API interna **no** se publica en el ingress (sólo `notifications`, `push` y `admin`); además exige API key.
- Comparación de API keys en tiempo constante contra hashes SHA-256. Cada servicio tiene su id y su espacio de
  idempotencia.
- Placeholders escapados por contexto; endpoints de Web Push validados (https público, sin IP literal) contra SSRF.
- pino redacta cookies, API keys, CSRF y cuerpos; los destinatarios se guardan enmascarados en el ledger.

Más: [ARCHITECTURE.md](./ARCHITECTURE.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [AGENTS.md](./AGENTS.md).
