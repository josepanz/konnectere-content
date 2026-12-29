# Configuración de konnectere-content

Variables validadas al arrancar en `src/config/app-config.ts`. Si algo falla, el proceso termina con `Configuración inválida:` y la lista de problemas. Las variables vacías se tratan como no definidas en las opcionales.

Convenciones: **Req.** `sí` = obligatoria; `condicional` = obligatoria bajo la condición indicada. Ejemplos ficticios.

## 1. Servidor

| Variable          | Tipo                                    | Default                 | Req. | Descripción                                                                       | Ejemplo                 |
| ----------------- | --------------------------------------- | ----------------------- | ---- | --------------------------------------------------------------------------------- | ----------------------- |
| `NODE_ENV`        | `development` \| `test` \| `production` | `development`           | no   | Con `production`, Swagger queda apagado por defecto.                              | `NODE_ENV=production`   |
| `PORT`            | int 1–65535                             | `3004` (imagen: `3000`) | no   | Puerto de escucha. La imagen fija `PORT=3000`.                                    | `PORT=3004`             |
| `LOG_LEVEL`       | `fatal` … `trace`, `silent`             | `info`                  | no   | Nivel de pino. Redacta cookies, `authorization`, `x-api-key`, tokens y passwords. | `LOG_LEVEL=info`        |
| `TRUST_PROXY`     | boolean                                 | `false`                 | no   | Activar detrás de ingress.                                                        | `TRUST_PROXY=true`      |
| `SWAGGER_ENABLED` | boolean                                 | `!production`           | no   | Publica `/api/content/v1/docs`.                                                   | `SWAGGER_ENABLED=false` |

## 2. Base de datos

| Variable       | Tipo              | Default | Req. | Descripción                                                                                                       | Ejemplo                                                            |
| -------------- | ----------------- | ------- | ---- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL` | string (Postgres) | —       | sí   | Base de content: plantillas, layouts, mensajes (ledger), notificaciones, suscripciones push y usuarios conocidos. | `postgresql://<usuario>:<clave>@localhost:5432/konnectere_content` |

## 3. Sesión y tiempo real

| Variable                       | Tipo                        | Default            | Req.                  | Descripción                                                                                                 | Ejemplo                                 |
| ------------------------------ | --------------------------- | ------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `SESSION_STRATEGY`             | `redis` \| `jwt`            | `redis`            | no                    | Estrategia de lectura de la sesión (igual que auth-bff).                                                    | `SESSION_STRATEGY=redis`                |
| `REDIS_URL`                    | URL                         | —                  | condicional (`redis`) | Redis de sesiones. **También se usa para el fan-out del SSE** aunque la sesión sea `jwt`, si está definido. | `REDIS_URL=redis://localhost:6379`      |
| `SESSION_JWT_KEYS`             | `kid:secreto[,kid:secreto]` | —                  | condicional (`jwt`)   | Claves compartidas con auth-bff.                                                                            | `SESSION_JWT_KEYS=k1:<BASE64_32_BYTES>` |
| `SESSION_JWT_ACTIVE_KID`       | string                      | primera clave      | no                    | —                                                                                                           | `SESSION_JWT_ACTIVE_KID=k1`             |
| `SESSION_JWT_MAX_BYTES`        | int > 0                     | default de bff-kit | no                    | —                                                                                                           | `SESSION_JWT_MAX_BYTES=3500`            |
| `SSE_MAX_CONNECTIONS_PER_USER` | int ≥ 1                     | `5`                | no                    | Conexiones SSE simultáneas por usuario. Por encima: **429**.                                                | `SSE_MAX_CONNECTIONS_PER_USER=5`        |

### Cookies y CSRF (iguales a konnectere-auth-bff)

auth-bff emite las cookies; este BFF solo las lee, así que estas variables deben tener **los mismos valores** en toda la
instancia (`sessionOptionsFromEnv`/`cookieSettingsFromEnv` de `@konnectere/bff-kit`, siempre con el `env` aislado de
`createApp`).

| Variable               | Tipo                    | Default                  | Req. | Descripción                                                                                                                                                                        | Ejemplo                                 |
| ---------------------- | ----------------------- | ------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `COOKIE_PREFIX`        | `^[a-z][a-z0-9]{1,15}$` | `knx`                    | no   | Nombres `<prefijo>_sid` (sesión) y `<prefijo>_csrf`. Inválido: no arranca.                                                                                                         | `COOKIE_PREFIX=acme`                    |
| `COOKIE_SECURE`        | boolean                 | `true`                   | no   | Con `true` y sin `COOKIE_DOMAIN` la cookie CSRF que se acepta es `__Host-<prefijo>_csrf`; con `false` (solo http local) o con dominio, `<prefijo>_csrf`. Nunca se aceptan las dos. | `COOKIE_SECURE=false` (solo dev http)   |
| `COOKIE_DOMAIN`        | string                  | —                        | no   | Igual que auth-bff (con dominio la CSRF no lleva `__Host-`).                                                                                                                       | `COOKIE_DOMAIN=acme.test`               |
| `APP_BASE_URL`         | URL                     | —                        | no   | Origen del shell: base de la allowlist de origen si falta `ALLOWED_ORIGINS`.                                                                                                       | `APP_BASE_URL=https://app.acme.test`    |
| `ALLOWED_ORIGINS`      | CSV de orígenes         | origen de `APP_BASE_URL` | no   | Orígenes aceptados en mutaciones con sesión, además del propio host. Mal formado: no arranca.                                                                                      | `ALLOWED_ORIGINS=https://app.acme.test` |
| `CSRF_ALLOW_SAME_SITE` | boolean                 | `false`                  | no   | Sin `Origin`, acepta `Sec-Fetch-Site: same-site` (subdominio hermano).                                                                                                             | `CSRF_ALLOW_SAME_SITE=true`             |

En métodos no seguros con sesión, `CsrfGuard` valida primero el origen y después el double-submit:

- `Origin` del propio host o de la allowlist: pasa. Otro `Origin` (o `null`): `403`.
- Sin `Origin`: `Sec-Fetch-Site: same-origin`/`none` pasa; `same-site` solo con `CSRF_ALLOW_SAME_SITE=true`; `cross-site`: `403`.
- Sin ninguno de los dos y con cookie de sesión (curl, scripts): `403`. Las rutas M2M `@ServiceToService()` con
  `X-Api-Key` y sin cookie no pasan por esta validación.

Cada rechazo emite el evento de auditoría `CSRF_REJECTED` (`reason`: `origin-not-allowed`, `cross-site`,
`same-site-not-allowed`, `no-origin-with-session` o `token`). Scripts y pruebas que muten con sesión deben mandar
`Origin` (el de `APP_BASE_URL`) o `Sec-Fetch-Site: same-origin`. Contrato completo: `docs/guide/cookies-y-csrf.md` de
konnectere-platform.

## 4. Rate limit

| Variable                 | Tipo    | Default | Req. | Descripción                                                                | Ejemplo                     |
| ------------------------ | ------- | ------- | ---- | -------------------------------------------------------------------------- | --------------------------- |
| `RATE_LIMIT_TTL_SECONDS` | int > 0 | `60`    | no   | Ventana por IP. `/internal/*`, `/health` y el stream SSE no tienen límite. | `RATE_LIMIT_TTL_SECONDS=60` |
| `RATE_LIMIT_MAX`         | int > 0 | `300`   | no   | Peticiones por ventana.                                                    | `RATE_LIMIT_MAX=300`        |

## 5. Clave M2M de entrada

| Variable           | Tipo                          | Default | Req.                                    | Descripción                                                                                                                         | Ejemplo                                |
| ------------------ | ----------------------------- | ------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `SERVICE_API_KEYS` | `id:sha256hex[,id:sha256hex]` | vacío   | no (vacío = `/internal/*` responde 401) | Hash SHA-256 (64 hex) de cada consumidor. Lo usan el CRM, auth-bff y admin-bff (este último también para `/internal/data-audit/*`). | `SERVICE_API_KEYS=crm:<SHA256_HEX_64>` |

Generar el hash sin dejar la clave en el historial:

```bash
read -rs KEY && printf '%s' "$KEY" | sha256sum | cut -d' ' -f1 && unset KEY
```

El id queda en `message.sourceService` cuando `X-Source-Service` no viene.

## 6. Cifrado del contenido de auditoría (`contentPolicy: AUDIT`)

Los mensajes marcados `AUDIT` guardan su contenido **cifrado** (AES-GCM con la clave activa) y lo eliminan al vencer la retención.

| Variable                           | Tipo                    | Default | Req.                       | Descripción                                                                       | Ejemplo                                        |
| ---------------------------------- | ----------------------- | ------- | -------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| `CONTENT_ENCRYPTION_KEYS`          | `id:base64[,id:base64]` | vacío   | condicional (para `AUDIT`) | Cada clave debe tener **32 bytes** en base64. Se pueden tener varias para rotar.  | `CONTENT_ENCRYPTION_KEYS=k1:<BASE64_32_BYTES>` |
| `CONTENT_ENCRYPTION_ACTIVE_KEY_ID` | string                  | —       | condicional                | Debe existir en `CONTENT_ENCRYPTION_KEYS`. Con claves definidas, es la que cifra. | `CONTENT_ENCRYPTION_ACTIVE_KEY_ID=k1`          |
| `CONTENT_AUDIT_RETENTION_DAYS`     | int ≥ 1                 | `30`    | no                         | Días que se conserva el contenido `AUDIT` cifrado antes de purgarlo.              | `CONTENT_AUDIT_RETENTION_DAYS=30`              |

Sin `CONTENT_ENCRYPTION_KEYS`, un envío con `contentPolicy: AUDIT` responde **422** `contentPolicy AUDIT requiere CONTENT_ENCRYPTION_KEYS`.

Errores de arranque: `CONTENT_ENCRYPTION_KEYS: la clave <id> debe tener 32 bytes (base64)` y `CONTENT_ENCRYPTION_ACTIVE_KEY_ID no está en CONTENT_ENCRYPTION_KEYS`.

## 7. Retención y purga

| Variable                           | Tipo           | Default     | Req. | Descripción                                                                                                            | Ejemplo                               |
| ---------------------------------- | -------------- | ----------- | ---- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `NOTIFICATION_READ_RETENTION_DAYS` | int ≥ 1        | `90`        | no   | Días antes de borrar notificaciones **ya leídas**.                                                                     | `NOTIFICATION_READ_RETENTION_DAYS=90` |
| `PURGE_ENABLED`                    | boolean        | `true`      | no   | Activa el job de purga programado.                                                                                     | `PURGE_ENABLED=true`                  |
| `PURGE_CRON`                       | expresión cron | `0 3 * * *` | no   | Cuándo corre la purga (con lock de Postgres). Borra el contenido `AUDIT` vencido y las notificaciones leídas antiguas. | `PURGE_CRON=0 3 * * *`                |

## 8. Plantillas, idioma y marca

| Variable                 | Tipo    | Default                                           | Req. | Descripción                                                                                                                                                                                                                                                                              | Ejemplo                       |
| ------------------------ | ------- | ------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `DEFAULT_LOCALE`         | string  | `es`                                              | no   | Locale de respaldo al renderizar.                                                                                                                                                                                                                                                        | `DEFAULT_LOCALE=es`           |
| `DEFAULT_BRAND_ID`       | string  | `default`                                         | no   | Marca (layout) por defecto.                                                                                                                                                                                                                                                              | `DEFAULT_BRAND_ID=default`    |
| `SEED_DEFAULT_TEMPLATES` | boolean | `true` en development/test, `false` en production | no   | Al arrancar, siembra el layout de `DEFAULT_BRAND_ID` y las plantillas por defecto (`welcome`, `password-reset`, `generic-notice`, `security-new-device`, `security-password-changed`) que falten. No duplica las existentes. Un error del seed sólo se registra y no impide el arranque. | `SEED_DEFAULT_TEMPLATES=true` |

## 9. Canal email

**Producción:** si un canal habilitado sólo tiene `log` el servicio **no arranca** (los mensajes quedarían `ACCEPTED` sin enviarse). Deshabilitá el canal con la variable vacía (`SMS_PROVIDERS=`), configurá un proveedor real o aceptá el riesgo con `ALLOW_LOG_PROVIDERS=true`. El ledger marca `simulated: true` los mensajes atendidos por `log`.

`EMAIL_PROVIDERS` es una lista ordenada con reintento sobre el siguiente proveedor. Valores: `smtp`, `log`.

| Variable             | Tipo        | Default                              | Req.                 | Descripción                                                                             | Ejemplo                                         |
| -------------------- | ----------- | ------------------------------------ | -------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `EMAIL_PROVIDERS`    | lista       | `log`                                | no                   | Proveedores en orden. `log` escribe el correo en el log (no sale a ningún lado).        | `EMAIL_PROVIDERS=smtp,log`                      |
| `EMAIL_FROM`         | string      | `Konnectere <no-reply@example.test>` | no                   | Remitente.                                                                              | `EMAIL_FROM=Konnectere <no-reply@example.test>` |
| `SMTP_HOST`          | string      | —                                    | condicional (`smtp`) | Servidor SMTP. Si falta con `smtp`: `EMAIL_PROVIDERS incluye smtp: requiere SMTP_HOST`. | `SMTP_HOST=smtp.example.test`                   |
| `SMTP_PORT`          | int 1–65535 | `587`                                | no                   | —                                                                                       | `SMTP_PORT=587`                                 |
| `SMTP_SECURE`        | boolean     | `false`                              | no                   | TLS implícito (puerto 465).                                                             | `SMTP_SECURE=false`                             |
| `SMTP_USER`          | string      | —                                    | no                   | Usuario SMTP.                                                                           | `SMTP_USER=<USUARIO>`                           |
| `SMTP_PASS`          | string      | —                                    | no                   | Clave SMTP.                                                                             | `SMTP_PASS=<CLAVE>`                             |
| `HEALTH_SMTP_VERIFY` | boolean     | `false`                              | no                   | Incluye la verificación SMTP en `/health/ready`.                                        | `HEALTH_SMTP_VERIFY=false`                      |

## 10. Canal SMS

`SMS_PROVIDERS` valores: `http`, `log`.

| Variable                 | Tipo                       | Default                         | Req.                 | Descripción                                                 | Ejemplo                                                |
| ------------------------ | -------------------------- | ------------------------------- | -------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| `SMS_PROVIDERS`          | lista                      | `log`                           | no                   | Proveedores en orden.                                       | `SMS_PROVIDERS=http,log`                               |
| `SMS_HTTP_URL`           | URL                        | —                               | condicional (`http`) | Endpoint del proveedor SMS.                                 | `SMS_HTTP_URL=https://sms.example.test/v1/messages`    |
| `SMS_HTTP_METHOD`        | `POST` \| `PUT` \| `PATCH` | `POST`                          | no                   | —                                                           | `SMS_HTTP_METHOD=POST`                                 |
| `SMS_HTTP_HEADERS`       | objeto JSON (string)       | `{}`                            | no                   | Cabeceras adicionales.                                      | `SMS_HTTP_HEADERS={"Authorization":"Bearer <TOKEN>"}`  |
| `SMS_HTTP_BODY_TEMPLATE` | JSON válido                | `{"to":"{to}","text":"{text}"}` | no                   | Cuerpo con `{to}` y `{text}`. Debe ser JSON válido.         | `SMS_HTTP_BODY_TEMPLATE={"to":"{to}","text":"{text}"}` |
| `SMS_HTTP_ID_PATH`       | ruta                       | `id`                            | no                   | Dónde está el id del mensaje en la respuesta del proveedor. | `SMS_HTTP_ID_PATH=id`                                  |
| `SMS_HTTP_TIMEOUT_MS`    | int > 0                    | `5000`                          | no                   | Timeout de la llamada.                                      | `SMS_HTTP_TIMEOUT_MS=5000`                             |

Si falta la URL con `http`: `SMS_PROVIDERS incluye http: requiere SMS_HTTP_URL`.

## 11. Canal push

`PUSH_PROVIDERS` valores: `webpush`, `fcm`, `log`.

| Variable               | Tipo          | Default                     | Req.                    | Descripción                                                                              | Ejemplo                                               |
| ---------------------- | ------------- | --------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `PUSH_PROVIDERS`       | lista         | `log`                       | no                      | Proveedores en orden.                                                                    | `PUSH_PROVIDERS=webpush,fcm`                          |
| `VAPID_PUBLIC_KEY`     | string        | —                           | condicional (`webpush`) | Clave pública VAPID (la expone `GET /push/vapid-public-key`).                            | `VAPID_PUBLIC_KEY=<CLAVE_PUBLICA>`                    |
| `VAPID_PRIVATE_KEY`    | string        | —                           | condicional (`webpush`) | Clave privada VAPID. **Secreto.**                                                        | `VAPID_PRIVATE_KEY=<CLAVE_PRIVADA>`                   |
| `VAPID_SUBJECT`        | string        | `mailto:admin@example.test` | no                      | Contacto VAPID que envía el servidor a los proveedores push (por convención, `mailto:`). | `VAPID_SUBJECT=mailto:soporte@example.test`           |
| `FCM_CREDENTIALS_JSON` | JSON (string) | —                           | condicional (`fcm`)     | Credenciales de servicio de Firebase, en línea.                                          | `FCM_CREDENTIALS_JSON={"type":"service_account",...}` |
| `FCM_CREDENTIALS_FILE` | ruta          | —                           | condicional (`fcm`)     | Alternativa: ruta a un archivo JSON de credenciales.                                     | `FCM_CREDENTIALS_FILE=/run/secrets/fcm.json`          |

Errores de arranque: `PUSH_PROVIDERS incluye webpush...` si faltan las claves VAPID, y `PUSH_PROVIDERS incluye fcm...` si faltan las credenciales. Con `fcm`, `firebase-admin` debe estar instalado (ver build args).

## 12. Ejemplo de entorno de desarrollo (sin credenciales reales)

```env
NODE_ENV=development
PORT=3004
DATABASE_URL=postgresql://<usuario>:<clave>@localhost:5432/konnectere_content
SESSION_STRATEGY=redis
REDIS_URL=redis://localhost:6379
SERVICE_API_KEYS=crm:<SHA256_HEX_64>
CONTENT_ENCRYPTION_KEYS=k1:<BASE64_32_BYTES>
CONTENT_ENCRYPTION_ACTIVE_KEY_ID=k1
EMAIL_PROVIDERS=log
SMS_PROVIDERS=log
PUSH_PROVIDERS=log
```

## 13. Adaptadores y puntos de extensión

| Canal     | Adaptadores                                                    | Fallback                               | Estado                                                              |
| --------- | -------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| **Email** | `smtp`, `log`                                                  | Por orden de `EMAIL_PROVIDERS`         | `smtp` real; `log` para desarrollo.                                 |
| **SMS**   | `http` (genérico, con plantilla de cuerpo configurable), `log` | Por orden de `SMS_PROVIDERS`           | Genérico: sirve para cualquier API REST que acepte JSON.            |
| **Push**  | `webpush` (VAPID), `fcm` (Firebase), `log`                     | Por orden de `PUSH_PROVIDERS`          | `fcm` es **opcional**: `firebase-admin` no viene en la imagen base. |
| **Inbox** | Interno (`notifications` + SSE)                                | —                                      | No requiere proveedor.                                              |
| **IdP**   | —                                                              | No aplica: content sólo lee la sesión. | —                                                                   |

Un `PENDING` huérfano (caída entre el INSERT y el UPDATE) se reintenta al repetir la clave una vez pasado `MESSAGE_PENDING_RETRY_SECONDS` (120).

Una entrega que falla con todos los proveedores queda `UNAVAILABLE` (reintentable repitiendo la misma `Idempotency-Key`). Un rechazo del proveedor queda `REJECTED`.

## 14. Build args de la imagen

| Build arg      | Default   | Descripción                                                                                                                                                                                                                                      |
| -------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_VERSION` | `24`      | Imagen base.                                                                                                                                                                                                                                     |
| `PNPM_VERSION` | `12.29.0` | pnpm del build.                                                                                                                                                                                                                                  |
| `MODULE_ID`    | `content` | Usado por el `HEALTHCHECK` (`/api/<MODULE_ID>/v1/health`).                                                                                                                                                                                       |
| `WITH_FCM`     | `false`   | Incluye `firebase-admin` (dependencia opcional, cientos de MB). Sin esto, `PUSH_PROVIDERS=fcm` falla al primer envío. Imagen de ejemplo: `docker build --build-arg WITH_FCM=true`. Instala todas las opcionales (también OpenTelemetry).         |
| `WITH_OTEL`    | `false`   | Incluye `@opentelemetry/*` para poder arrancar con `OTEL_ENABLED=true` ([observabilidad](https://github.com/konnectere/konnectere-platform/blob/develop/docs/guide/observabilidad.md)). Instala todas las opcionales (también `firebase-admin`). |

Token para dependencias privadas: `NPM_TOKEN` como secret de build. No queda en la imagen.

## 15. Mensajería avanzada

Variables validadas en `src/config/messaging-config.ts` (mismo mecanismo y mismo mensaje `Configuración inválida:`). Todas son opcionales con default.

### 15.1 Segmentación y destinatarios

| Variable                    | Tipo                | Default                                           | Descripción                                                                                                                                          |
| --------------------------- | ------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RECIPIENT_RESOLVER`        | `claims` \| `http`  | `claims`                                          | Adaptador del puerto de resolución por jerarquía (ver [implementacion.md §7](./implementacion.md#7-decisiones-de-diseño-de-la-mensajería-avanzada)). |
| `RECIPIENT_HTTP_URL`        | URL                 | —                                                 | Obligatoria con `http`: endpoint que recibe `POST {type, selectors}` y responde `{userIds:[…]}`.                                                     |
| `RECIPIENT_HTTP_HEADERS`    | JSON objeto         | `{}`                                              | Cabeceras del directorio (típicamente un token). **Secreto**.                                                                                        |
| `RECIPIENT_HTTP_TIMEOUT_MS` | int                 | `5000`                                            | Timeout de la consulta.                                                                                                                              |
| `RECIPIENT_MAX`             | int                 | `100000`                                          | Tope de destinatarios de un broadcast; por encima el envío queda `FAILED` (`RECIPIENT_MAX`).                                                         |
| `BROADCAST_CSV_MAX_ROWS`    | int                 | `5000`                                            | Filas máximas del CSV de destinatarios y selectores máximos de un destino. Más filas: **413**.                                                       |
| `BROADCAST_CSV_COLUMNS`     | `lógico=cabecera,…` | `user=userId,tenant=tenant,group=group,unit=unit` | Nombres de columna del CSV (insensible a mayúsculas). Ej.: `user=email,unit=sucursal`.                                                               |
| `ACTION_URL_ALLOWED_HOSTS`  | lista               | vacío                                             | Hosts `https` admitidos en `link`/`actionUrl`. Vacío = sólo rutas relativas (`/ruta`).                                                               |

### 15.2 Programación

| Variable                      | Tipo    | Default     | Descripción                                                                                                                    |
| ----------------------------- | ------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `BROADCAST_SCHEDULER_ENABLED` | boolean | `true`      | Registra el cron que publica los broadcasts vencidos. Apagarlo en réplicas que no deban procesarlos.                           |
| `BROADCAST_SCHEDULER_CRON`    | cron    | `* * * * *` | Frecuencia. Cada ejecución toma el advisory lock `7340113`; sin lock no hace nada.                                             |
| `BROADCAST_STUCK_MINUTES`     | int     | `10`        | Un `SENDING` sin avance durante este tiempo (el proceso cayó) vuelve a `SCHEDULED`. El reenvío no duplica (único por usuario). |

### 15.3 Anuncios al login

| Variable                         | Tipo | Default | Descripción                                                               |
| -------------------------------- | ---- | ------- | ------------------------------------------------------------------------- |
| `ANNOUNCEMENT_MAX_DAILY_CAP`     | int  | `5`     | Máximo permitido para el tope diario de un anuncio (el mínimo es 1).      |
| `ANNOUNCEMENT_DEFAULT_DAILY_CAP` | int  | `1`     | Tope si el alta no lo indica (no puede superar el máximo).                |
| `ANNOUNCEMENT_TIMEZONE`          | IANA | `UTC`   | Zona con la que se define "el día" del contador. Ej.: `America/Asuncion`. |

### 15.4 Imágenes adjuntas

| Variable                                    | Tipo                  | Default                                     | Descripción                                                                                          |
| ------------------------------------------- | --------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`                            | `none`\|`local`\|`s3` | `none`                                      | `none`: las funciones de imagen responden **503**. `local`: sólo desarrollo (falla en `production`). |
| `S3_ENDPOINT`                               | URL                   | `https://s3.<región>.amazonaws.com`         | Endpoint S3-compatible (MinIO, Ceph, …).                                                             |
| `S3_REGION`                                 | string                | `us-east-1`                                 | Región de la firma SigV4.                                                                            |
| `S3_BUCKET`                                 | string                | —                                           | Obligatoria con `s3`.                                                                                |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | string                | —                                           | Obligatorias con `s3`. **Secretos**.                                                                 |
| `S3_FORCE_PATH_STYLE`                       | boolean               | `true`                                      | `true` = `endpoint/bucket/clave` (MinIO); `false` = `bucket.endpoint/clave`.                         |
| `STORAGE_LOCAL_DIR`                         | ruta                  | `./data/uploads`                            | Directorio del adaptador local.                                                                      |
| `STORAGE_LOCAL_SECRET`                      | string (16+)          | —                                           | Obligatoria con `local`: secreto del HMAC de las URL firmadas.                                       |
| `STORAGE_PUBLIC_BASE_URL`                   | URL                   | vacío (ruta relativa)                       | Origen con el que se arman las URL del adaptador local.                                              |
| `IMAGE_MAX_BYTES`                           | int                   | `2097152`                                   | Tamaño máximo por imagen (va firmado en la URL de subida).                                           |
| `IMAGE_ALLOWED_TYPES`                       | lista                 | `image/png,image/jpeg,image/webp,image/gif` | Tipos MIME aceptados (siempre dentro de png/jpeg/webp/gif).                                          |
| `IMAGE_UPLOAD_URL_TTL_SECONDS`              | int (≥ 30)            | `300`                                       | Vigencia de la URL de subida.                                                                        |
| `IMAGE_URL_TTL_SECONDS`                     | int (≥ 30)            | `300`                                       | Vigencia de la URL de lectura que ve el usuario.                                                     |

Con S3 real, la red de la NetworkPolicy debe permitir el puerto del endpoint (el egress base admite 443; MinIO en `9000` requiere agregarlo) y el bucket debe tener CORS que permita `PUT` desde el origen del backoffice.

### 15.5 Dispositivos conocidos

| Variable                    | Tipo    | Default | Descripción                                                                                          |
| --------------------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `DEVICE_RETENTION_DAYS`     | int     | `180`   | Un dispositivo no visto en este lapso se purga (cron de purga existente).                            |
| `DEVICE_MAX_PER_USER`       | int     | `20`    | Dispositivos recordados por usuario (se descartan los menos recientes).                              |
| `DEVICE_FINGERPRINT_PEPPER` | string  | vacío   | Pepper del HMAC de la huella. **Secreto**; si cambia, todos los dispositivos pasan a "nuevos".       |
| `DEVICE_ALERT_FIRST_LOGIN`  | boolean | `false` | Alertar también el primer dispositivo de un usuario (por defecto no: sería una alerta en cada alta). |

### 15.6 Estado de entrega de SMS

| Variable                          | Tipo    | Default                                      | Descripción                                                                                                              |
| --------------------------------- | ------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `SMS_STATUS_POLL_ENABLED`         | boolean | `true`                                       | Consulta periódica del estado a los proveedores que lo soportan (`http` con `SMS_HTTP_STATUS_URL`).                      |
| `SMS_STATUS_POLL_CRON`            | cron    | `*/2 * * * *`                                | Frecuencia (advisory lock `7340116`).                                                                                    |
| `SMS_STATUS_MAX_AGE_HOURS`        | int     | `48`                                         | No se consultan SMS más viejos.                                                                                          |
| `SMS_STATUS_MIN_INTERVAL_SECONDS` | int     | `60`                                         | Intervalo mínimo entre consultas del mismo mensaje.                                                                      |
| `SMS_HTTP_STATUS_URL`             | URL     | —                                            | Consulta `GET` con el marcador `{id}` (id del proveedor), con los mismos headers que el envío.                           |
| `SMS_HTTP_STATUS_PATH`            | ruta    | `status`                                     | Ubicación (`a.b.c`) del estado en la respuesta JSON.                                                                     |
| `SMS_HTTP_STATUS_DELIVERED`       | lista   | `delivered,DELIVERED,DELIVRD`                | Valores que significan "entregado".                                                                                      |
| `SMS_HTTP_STATUS_FAILED`          | lista   | `failed,FAILED,UNDELIVERED,REJECTED,EXPIRED` | Valores que significan "fallido". Cualquier otro valor se considera pendiente. Los mismos valores clasifican el webhook. |

El webhook (`POST /internal/webhooks/sms-status`) sirve a proveedores que notifican en lugar de ser consultados; el proveedor `log` nunca genera seguimiento.

### 15.7 Permisos nuevos

`content:broadcasts.read|write`, `content:announcements.read|write`, `content:events.read|write`, `content:rules.read|write` (motor de reglas). `content:notifications.send` sigue habilitando el alta de broadcasts. Hay que otorgarlos a los roles en auth-bff.

### 15.8 Motor de reglas de notificación

Detalle funcional en [reglas.md](reglas.md). Todas opcionales (valores por defecto en el ConfigMap `k8s/base/configmap.yaml`).

| Variable                        | Tipo   | Por defecto | Descripción                                                                                                                                                  |
| ------------------------------- | ------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RULES_ENGINE_ENABLED`          | bool   | `true`      | Apagado, `POST /internal/events/emit` responde 503 y el job de cola no corre. Las reglas se pueden seguir editando.                                          |
| `EVENT_CONTEXT_MAX_BYTES`       | número | `32768`     | Tamaño máximo del `context` de un `emit` (413 si se pasa; mínimo 256).                                                                                       |
| `EVENT_SYNC_MAX_RECIPIENTS`     | número | `500`       | Destinatarios únicos que se procesan en la misma request; por encima, la emisión queda `QUEUED` y la toma el job.                                            |
| `EVENT_EMISSION_RETENTION_DAYS` | número | `90`        | Retención del ledger de emisiones terminadas (purga diaria bajo advisory lock).                                                                              |
| `RULES_MAX_PER_EVENT`           | número | `50`        | Reglas por evento (alta y duplicado devuelven 422 al llegar al tope; el motor evalúa hasta ese número).                                                      |
| `RULE_RECIPIENT_SPECS_MAX`      | número | `20`        | Bloques de destinatarios por regla.                                                                                                                          |
| `EVENT_QUEUE_CRON`              | cron   | `* * * * *` | Frecuencia del job de cola de emisiones (requiere `BROADCAST_SCHEDULER_ENABLED=true`; reencola `PROCESSING` colgadas tras `BROADCAST_STUCK_MINUTES`).        |
| `EVENT_SOURCE_ALIASES`          | lista  | vacío       | `idM2M=prefijo` separados por coma. Por defecto el `source` y el prefijo de eventos de un servicio son su id M2M; con `crm-bff=crm` emite y declara `crm.*`. |
| `SEED_DEFAULT_RULES`            | bool   | `true`      | Siembra los eventos/reglas por defecto (una sola vez, al crearse el evento).                                                                                 |

También se reutilizan `RECIPIENT_MAX` (tope de destinatarios por regla), `RECIPIENT_RESOLVER`, `ACTION_URL_ALLOWED_HOSTS` y `BROADCAST_CSV_MAX_ROWS` (máximo de selectores por bloque `target`).

## 16. Auditoría de datos y eventos (opcional)

Content participa en el ecosistema de auditoría (guía maestra: `konnectere-platform/docs/guia/guia-implementacion.md#auditoría-eventos-datos-y-logs`): auditoría de datos antes/después por trigger y el evento `PERMISSION_DENIED`. Todo es opcional: sin variables no depende de otro servicio ni deja de arrancar. Se correlaciona por `traceId` (`X-Request-Id`). La auditoría del ledger de mensajes (`contentPolicy: AUDIT`, sección 6) es otra cosa y no cambia.

| Variable                                                       | Default                                           | Descripción                                                                                                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATA_AUDIT_ENABLED`                                           | `true` fuera de producción, `false` en producción | Registra el interceptor de contexto y monta `/internal/data-audit/*` (M2M con `SERVICE_API_KEYS`; hace falta la clave de admin-bff). **En producción hay que habilitarla** (con la migración `data_audit` aplicada). |
| `AUDIT_SOURCE_ID`                                              | `SERVICE_NAME` o `bff`                            | Id de esta fuente en admin-bff (`content`).                                                                                                                                                                          |
| `DATA_AUDIT_ANCHOR_INTERVAL_MS`                                | `3600000`                                         | Cada cuánto se crea el ancla global de la cadena; `0` lo desactiva. Seguro con varias réplicas.                                                                                                                      |
| `DATA_AUDIT_RELAY_ENABLED` / `_URL` / `_API_KEY`               | `false` / vacío / vacío                           | Relay de cambios a `http://<admin-bff>/api/admin/v1/internal/data-changes`; exige URL. Clave en el Secret (hash en admin-bff con id `content`).                                                                      |
| `DATA_AUDIT_RELAY_INTERVAL_MS` / `_BATCH_SIZE` / `_TIMEOUT_MS` | `5000` / `200` / `5000`                           | Cadencia, lote y timeout.                                                                                                                                                                                            |
| `AUDIT_EVENTS_ENABLED` / `_INGEST_URL` / `_API_KEY`            | `false` / vacío / vacío                           | Outbox de eventos (`PERMISSION_DENIED`) a `http://<admin-bff>/api/admin/v1/internal/audit-events`; exige URL.                                                                                                        |
| `AUDIT_EVENTS_INTERVAL_MS` / `_MAX_ATTEMPTS` / `_TIMEOUT_MS`   | `5000` / `10` / `3000`                            | Cadencia del despachador, intentos antes de `dead` y timeout.                                                                                                                                                        |

Un booleano inválido hace fallar el arranque; una configuración incompleta (p. ej. relay habilitado sin URL) deja un aviso en el log y desactiva esa pieza.

### 16.1 Tablas con auditoría de datos

`notification_rule` se suma a las tablas auditadas (migración `20261217120000_rules_engine`).

`layout`, `template`, `broadcast`, `announcement`, `event_definition` y `notification_preference`. **No** se auditan: `message` (ledger inmutable, alto volumen y con contenido cifrado), `notification`, `push_subscription` (tokens y endpoints), `known_user`, `known_device` y `announcement_view` (estado de alta frecuencia por usuario). Cada cambio queda en `data_audit_log` (append-only) con `old_data`/`new_data` (solo columnas cambiadas), actor (`user:<userId>` de la sesión, `service:<id>` en M2M), motivo (`X-Change-Reason` o campo `reason`), `traceId`, IP enmascarada y user-agent resumido.

- **Convivencia con las columnas propias:** las tablas ya tenían `createdAt`, `createdBy`, `updatedAt`, `updatedBy` y `version` en camelCase. La auditoría agrega columnas **nuevas en snake_case** (`created_at`, `created_by`, `last_changed_at`, `last_changed_by`, `changed_reason`, `aud_version`, `checksum`, `change_signature`) que conviven sin tocar las propias; en `schema.prisma` las dos primeras son `auditCreatedAt` y `auditCreatedBy`. `version` (concurrencia optimista, `If-Match`) y `aud_version` son independientes.
- **Volátiles:** `updatedAt` en todas; un cambio solo de volátiles sin actor no genera versión.
- **Jobs sin request** (scheduler de broadcasts, purga): quedan como `system:konnectere-content` (el pool de Postgres fija `application_name`).
- **Redacción:** no hay columnas secretas en estas tablas; el trigger igualmente oculta cualquier `*_hash`, `*secret*`, `password*` o `token*` que se agregue.

### 16.2 Evento PERMISSION_DENIED

Un 403 de `PermissionsGuard` emite `PERMISSION_DENIED` (`outcome: denied`, actor, recurso `METHOD /ruta`, permisos requeridos, traza, IP enmascarada, `module: content`) al outbox `audit_event_outbox`, entregado a admin-bff con `AUDIT_EVENTS_*`. Best-effort: un fallo nunca cambia la respuesta.
