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

## 4. Rate limit

| Variable                 | Tipo    | Default | Req. | Descripción                                                                | Ejemplo                     |
| ------------------------ | ------- | ------- | ---- | -------------------------------------------------------------------------- | --------------------------- |
| `RATE_LIMIT_TTL_SECONDS` | int > 0 | `60`    | no   | Ventana por IP. `/internal/*`, `/health` y el stream SSE no tienen límite. | `RATE_LIMIT_TTL_SECONDS=60` |
| `RATE_LIMIT_MAX`         | int > 0 | `300`   | no   | Peticiones por ventana.                                                    | `RATE_LIMIT_MAX=300`        |

## 5. Clave M2M de entrada

| Variable           | Tipo                          | Default | Req.                                    | Descripción                                                  | Ejemplo                                |
| ------------------ | ----------------------------- | ------- | --------------------------------------- | ------------------------------------------------------------ | -------------------------------------- |
| `SERVICE_API_KEYS` | `id:sha256hex[,id:sha256hex]` | vacío   | no (vacío = `/internal/*` responde 401) | Hash SHA-256 (64 hex) de cada consumidor. Hoy lo usa el CRM. | `SERVICE_API_KEYS=crm:<SHA256_HEX_64>` |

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

| Variable                 | Tipo    | Default                                           | Req. | Descripción                                                                                                                                                                                                                          | Ejemplo                       |
| ------------------------ | ------- | ------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| `DEFAULT_LOCALE`         | string  | `es`                                              | no   | Locale de respaldo al renderizar.                                                                                                                                                                                                    | `DEFAULT_LOCALE=es`           |
| `DEFAULT_BRAND_ID`       | string  | `default`                                         | no   | Marca (layout) por defecto.                                                                                                                                                                                                          | `DEFAULT_BRAND_ID=default`    |
| `SEED_DEFAULT_TEMPLATES` | boolean | `true` en development/test, `false` en production | no   | Al arrancar, siembra el layout de `DEFAULT_BRAND_ID` y las plantillas por defecto (`welcome`, `password-reset`, `generic-notice`) que falten. No duplica las existentes. Un error del seed sólo se registra y no impide el arranque. | `SEED_DEFAULT_TEMPLATES=true` |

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

| Build arg      | Default   | Descripción                                                                                                                                                                        |
| -------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_VERSION` | `24`      | Imagen base.                                                                                                                                                                       |
| `PNPM_VERSION` | `12.29.0` | pnpm del build.                                                                                                                                                                    |
| `MODULE_ID`    | `content` | Usado por el `HEALTHCHECK` (`/api/<MODULE_ID>/v1/health`).                                                                                                                         |
| `WITH_FCM`     | `false`   | Incluye `firebase-admin` (dependencia opcional, cientos de MB). Sin esto, `PUSH_PROVIDERS=fcm` falla al primer envío. Imagen de ejemplo: `docker build --build-arg WITH_FCM=true`. |

Token para dependencias privadas: `NPM_TOKEN` como secret de build. No queda en la imagen.
