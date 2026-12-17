# Troubleshooting de konnectere-content

Errores reales con su causa en el código. Mensajes tal como salen del proceso o de la API.

## A. El proceso no arranca

| Mensaje                                                               | Causa                                                   | Solución                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| `SESSION_STRATEGY=redis requiere REDIS_URL`                           | Sesiones Redis sin URL.                                 | Definir `REDIS_URL`.                                      |
| `SESSION_STRATEGY=jwt requiere SESSION_JWT_KEYS`                      | Modo JWT sin claves.                                    | Copiar las claves de auth-bff.                            |
| `CONTENT_ENCRYPTION_KEYS: la clave <id> debe tener 32 bytes (base64)` | La clave decodificada no mide 32 bytes.                 | Generar con `openssl rand -base64 32`.                    |
| `CONTENT_ENCRYPTION_ACTIVE_KEY_ID no está en CONTENT_ENCRYPTION_KEYS` | La clave activa no está en la lista.                    | Agregar la clave o corregir el id.                        |
| `EMAIL_PROVIDERS incluye smtp: requiere SMTP_HOST`                    | SMTP en la lista sin host.                              | Definir `SMTP_HOST`.                                      |
| `SMS_PROVIDERS incluye http: requiere SMS_HTTP_URL`                   | SMS HTTP sin URL.                                       | Definir `SMS_HTTP_URL`.                                   |
| `SMS_HTTP_BODY_TEMPLATE debe ser JSON válido`                         | La plantilla del cuerpo no parsea.                      | Corregir el JSON; usar `{to}` y `{text}` como marcadores. |
| `SMS_HTTP_HEADERS` no es objeto JSON                                  | Formato inválido.                                       | `{"Authorization":"Bearer <TOKEN>"}`.                     |
| `PUSH_PROVIDERS incluye webpush ...`                                  | Falta `VAPID_PUBLIC_KEY` o `VAPID_PRIVATE_KEY`.         | Generar el par VAPID y cargarlo.                          |
| `PUSH_PROVIDERS incluye fcm ...`                                      | Faltan `FCM_CREDENTIALS_JSON` o `FCM_CREDENTIALS_FILE`. | Cargar las credenciales de servicio.                      |

## B. Errores de API

| Respuesta                                                                    | Causa                                                                               | Solución                                                                                |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `400 Idempotency-Key requerida (8-128 caracteres: letras, números, . _ : -)` | Falta la clave o tiene caracteres no permitidos.                                    | Usar una clave estable por evento.                                                      |
| `401 API key requerida` / `API key inválida`                                 | M2M sin clave o con clave que no coincide.                                          | Revisar `SERVICE_API_KEYS` (el hash, no la clave) y el header `X-Api-Key`.              |
| `409 La Idempotency-Key ya se usó con un contenido distinto`                 | Se reutilizó una clave con otro cuerpo.                                             | Es una protección: generar otra clave para el contenido nuevo.                          |
| `400 X-User-Reference inválido`                                              | Más de 128 caracteres o caracteres de control.                                      | Enviar un identificador simple.                                                         |
| `422 Plantilla "<key>" (<canal>) no encontrada o inactiva`                   | No hay versión activa para ese key, canal y locale (ni para el locale por defecto). | Crear la plantilla o activarla. Verificar el `locale` enviado.                          |
| `422 contentPolicy AUDIT requiere CONTENT_ENCRYPTION_KEYS`                   | Se pidió auditoría cifrada sin claves.                                              | Configurar `CONTENT_ENCRYPTION_KEYS` y `CONTENT_ENCRYPTION_ACTIVE_KEY_ID`.              |
| `400 email requiere subject`                                                 | Plantilla de email sin asunto.                                                      | Enviar `subject`.                                                                       |
| `400 endpoint inválido (https público)`                                      | Endpoint de push no `https`, con IP, `localhost`, sufijo interno o credenciales.    | Usar el endpoint real del navegador (https, dominio público).                           |
| `404 Suscripción no encontrada`                                              | La suscripción no es del usuario o no existe.                                       | Verificar el id y la sesión.                                                            |
| `429 Demasiadas conexiones de stream abiertas`                               | Se superó `SSE_MAX_CONNECTIONS_PER_USER` (5).                                       | Cerrar pestañas o conexiones viejas. El cliente no debe abrir un stream por componente. |
| `403 Permisos insuficientes` en `/admin/notifications/broadcast`             | Falta `content:notifications.send`.                                                 | Asignar el permiso.                                                                     |

## C. Mensajes que no salen

| Síntoma                                                                              | Causa                                                                                                                                                  | Solución                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| El mensaje queda `ACCEPTED` pero nunca llega                                         | El proveedor es `log`: responde `accepted` **sin enviar nada**.                                                                                        | Configurar un proveedor real (`EMAIL_PROVIDERS=smtp`, etc.). Es la configuración por defecto: revisarla en producción.                                                                                 |
| El mensaje queda `REJECTED` con `sin proveedor de correo` o `sin suscripciones push` | No hay proveedor para el canal, o el usuario no tiene suscripciones push.                                                                              | Revisar los proveedores o que el usuario haya registrado una suscripción.                                                                                                                              |
| `UNAVAILABLE` con `error` de red o timeout                                           | Todos los proveedores de la cadena fallaron con un error transitorio.                                                                                  | Repetir la **misma** `Idempotency-Key`: el sistema reintenta la entrega sobre el mismo registro.                                                                                                       |
| `PENDING` que no cambia                                                              | El proceso cayó entre el `INSERT` y el `UPDATE`.                                                                                                       | Repetir la misma clave: pasado `MESSAGE_PENDING_RETRY_SECONDS` (120 s) se reintenta la entrega sobre el mismo registro; antes devuelve el `PENDING` actual (puede estar en curso).                     |
| Un broadcast por permiso informa `recipients: 0`                                     | Sólo se consideran usuarios **vistos** por content (que llamaron `/notifications/me` o el stream). Un usuario nuevo no cuenta hasta su primera visita. | Es el diseño de `known_user`. Usar `userIds` para llegar a usuarios concretos.                                                                                                                         |
| Push `REJECTED` para un usuario                                                      | No tiene suscripciones registradas.                                                                                                                    | Pedir al usuario que registre `POST /push/subscriptions`.                                                                                                                                              |
| `kind: fcm` falla al enviar con `firebase-admin no está instalado`                   | La imagen base no incluye la dependencia opcional.                                                                                                     | Construir con `--build-arg WITH_FCM=true` (imagen `-fcm`).                                                                                                                                             |
| Push `webpush` falla con el proveedor                                                | Claves VAPID que no corresponden a las de la suscripción del navegador.                                                                                | Usar el mismo par VAPID que se entregó al navegador (`GET /push/vapid-public-key`).                                                                                                                    |
| El correo de reset del usuario no llega                                              | auth-bff con `NOTIFIER=log` (no envía) o sin `CONTENT_INTERNAL_URL`/`CONTENT_API_KEY`, o falta la plantilla `CONTENT_RESET_TEMPLATE` en content.       | Configurar `NOTIFIER=content` en auth-bff con la URL interna y la clave M2M, y verificar que la plantilla exista (`SEED_DEFAULT_TEMPLATES=true` la siembra). Ver la guía de configuración de auth-bff. |

## D. Tiempo real (SSE)

| Síntoma                                                       | Causa                                                                        | Solución                                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| El stream conecta pero no llegan eventos detrás de un ingress | Buffering del proxy.                                                         | Verificar `X-Accel-Buffering: no` (ya se envía) y desactivar el buffering en el ingress.                            |
| En dos réplicas, un evento sólo llega a clientes de una       | `REDIS_URL` no definido: el fan-out queda en memoria de cada réplica.        | Definir `REDIS_URL` (aunque la sesión sea `jwt`).                                                                   |
| El cliente se desconecta cada cierto tiempo                   | El stream se cierra al vencer la sesión (por diseño) o un timeout del proxy. | Reconectar tras re-autenticar. Ajustar el timeout del ingress. `retry: 5000` indica al navegador cuándo reintentar. |
| No llega `unread-count` al conectar                           | Error al leer el contador.                                                   | Revisar la base y el log.                                                                                           |

## E. Purga y retención

| Síntoma                                  | Causa                                                                                         | Solución                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Notificaciones leídas que no se borran   | `PURGE_ENABLED=false`, o `NOTIFICATION_READ_RETENTION_DAYS` alto.                             | Revisar la configuración. La purga corre con `PURGE_CRON`. |
| `ran: false` en la purga                 | Otra réplica tiene el lock de Postgres. Es normal con varias réplicas.                        | Ninguna acción.                                            |
| Contenido `AUDIT` que sigue sin borrarse | Se purga al vencer `contentExpiresAt` (`CONTENT_AUDIT_RETENTION_DAYS`) en el siguiente ciclo. | Esperar el próximo ciclo o revisar `PURGE_CRON`.           |

## F. Plantillas y layouts

| Síntoma                                                                      | Causa                                                                                                                    | Solución                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Al arrancar aparecen plantillas o un layout que no se crearon a mano         | `SEED_DEFAULT_TEMPLATES` es `true` por defecto en development/test (y `false` en production) y siembra las que falten.   | Es el comportamiento esperado. Para no sembrar, `SEED_DEFAULT_TEMPLATES=false`; para sembrar en production, `true`. |
| Un `POST /admin/layouts` reemplazó el layout de la marca                     | Antes el POST hacía upsert por `brandId`. Ahora reemplazar exige `If-Match`/`version` (`428` sin ella, `409` si cambió). | Leer el layout, reenviar con su `version`.                                                                          |
| El servicio no arranca en production: `... el proveedor "log" no envía nada` | Un canal habilitado sólo tiene el proveedor `log`.                                                                       | Configurar un proveedor real, vaciar la variable para deshabilitar el canal, o `ALLOW_LOG_PROVIDERS=true`.          |
| Editar una plantilla no cambia lo que se envía a una versión ya usada        | `PUT` edita **en el lugar** la versión existente.                                                                        | Crear una versión nueva con `POST` si el cambio debe ser trazable.                                                  |
| Preview con `templateKey: ""`                                                | Es un borrador directo, no una plantilla guardada.                                                                       | Esperado.                                                                                                           |

## G. Base de datos y migraciones

| Síntoma                                     | Causa                                                                                                    | Solución                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `P1001 Can't reach database server`         | `DATABASE_URL` o red.                                                                                    | Verificar host, puerto y credenciales.                       |
| Migración con checksum distinto             | Migración editada tras aplicarse.                                                                        | No editarla. Corregir `_prisma_migrations` sin resetear.     |
| Migración colgada detrás de un pooler       | El pooler en modo transacción no soporta DDL ni advisory locks.                                          | Migrar con conexión directa.                                 |
| Borrado manual de mensajes o notificaciones | La purga programada (`PURGE_CRON`) es la vía de borrado prevista. Borrar a mano con SQL rompe el ledger. | Usar la purga, o planificar la limpieza con criterio de DBA. |

## H. Health

| Síntoma                                           | Causa                                            | Solución                                                                             |
| ------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `/health/ready` en `503` con `email:<proveedor>`  | `HEALTH_SMTP_VERIFY=true` y el SMTP no responde. | Revisar `SMTP_HOST`, puerto, TLS y credenciales. O poner `HEALTH_SMTP_VERIFY=false`. |
| `/health/ready` en `503` con `postgres` o `redis` | Dependencia caída.                               | Revisar la URL y la red.                                                             |

## I. Auditoría de datos y eventos

| Síntoma                                                                    | Causa                                                                    | Solución                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `relation "data_audit_log" does not exist` o 500 en `/internal/data-audit` | Falta la migración `*_data_audit`                                        | `pnpm db:migrate` / revisar el Job de migración                        |
| `/internal/data-audit` responde 404                                        | `DATA_AUDIT_ENABLED=false` (default en producción)                       | Habilitarla                                                            |
| `/internal/data-audit` responde 401                                        | Falta `X-Api-Key` o la clave no está en `SERVICE_API_KEYS`               | Agregar `admin-bff:<sha256>`                                           |
| Los cambios de un job quedan como `system:konnectere-content`              | Sin request no hay actor                                                 | Es lo esperado; para atribuir, `withAuditContext`                      |
| Un 403 no genera `PERMISSION_DENIED`                                       | `AUDIT_EVENTS_ENABLED` apagado o sin `AUDIT_EVENTS_INGEST_URL`           | Revisar los avisos de arranque                                         |
| El motivo llega con caracteres rotos (`Ã³`)                                | Los headers HTTP son latin1: `X-Change-Reason` solo admite ASCII         | Usar el campo `reason` del cuerpo (UTF-8) o evitar tildes en el header |
| Filas de `audit_event_outbox` con `dead = true`                            | Se agotó `AUDIT_EVENTS_MAX_ATTEMPTS` contra admin-bff (401 o red)        | Corregir clave/URL y poner `dead = false, attempts = 0`                |
| El relay no avanza                                                         | Sin URL, transacción larga abierta en el clúster o lo tiene otra réplica | Esperar; solo toma transacciones cerradas                              |
| `verify` devuelve `LIVE_ROW_MISMATCH` o `ANCHOR_MISMATCH`                  | Fila modificada sin pasar por el trigger o filas del log borradas        | Investigar; restaurar desde backup                                     |
| `data_audit_log es append-only`                                            | `UPDATE`/`DELETE`/`TRUNCATE` del log                                     | Esperado; purgar solo con `fn_knx_data_audit_purge`                    |

## J. Motor de reglas

| Síntoma                                                     | Causa                                                                                               | Solución                                                                                               |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `emit` responde 404                                         | El evento no existe o está inactivo                                                                 | Declararlo con `PUT /internal/events/definitions` o activarlo en la consola                            |
| `emit` responde 403                                         | El evento es de otro `source` o no tiene `source`                                                   | Usar una clave con el prefijo del productor; revisar `EVENT_SOURCE_ALIASES`; declararlo para adoptarlo |
| `emit` responde 409                                         | La `Idempotency-Key` ya se usó con otro evento                                                      | Usar una clave por acción                                                                              |
| `emit` responde 413 / 422                                   | Contexto mayor a `EVENT_CONTEXT_MAX_BYTES` o con más de 8 niveles                                   | Mandar sólo los datos que usan las reglas                                                              |
| `emit` responde 503                                         | `RULES_ENGINE_ENABLED=false`                                                                        | Habilitarlo                                                                                            |
| La emisión queda `NO_RULES`                                 | No hay reglas activas o ninguna coincidió                                                           | Ver `GET /admin/emissions/:id`: `evaluation[].conditionTrace` muestra qué se comparó                   |
| Coincide pero nadie recibe (`recipients: 0`)                | La ruta del contexto no existe, id inválido, o el actor es el único destinatario                    | Revisar `warnings` (`context_path_missing:*`), `excludeActor` y `excludeUserIds`                       |
| `skipped` con `preference_disabled`                         | El usuario desactivó el canal para ese evento                                                       | Esperado; marcar el evento `mandatory` si es crítico                                                   |
| `skipped` con `throttled`                                   | Hay una ventana de throttle vigente para ese destinatario                                           | Esperado; ajustar `windowSeconds` o la clave                                                           |
| `skipped` con `no_contact` / `invalid_contact` (email, sms) | El contexto no trae `contacts.<userId>` (o `contact` con un solo destinatario)                      | Incluir el contacto en el `emit`                                                                       |
| `skipped` con `no_content`                                  | Ni plantilla (regla o evento) ni `content` inline para ese canal                                    | Completar el contenido de la regla                                                                     |
| Texto con huecos                                            | Variable faltante en el contexto (`missing:<ruta>`)                                                 | Corregir el contexto o la plantilla; la vista previa lo advierte                                       |
| Falta el botón de acción                                    | `action_url_dropped`: variable faltante o URL fuera de `ACTION_URL_ALLOWED_HOSTS`                   | Usar ruta relativa o agregar el host; revisar la variable                                              |
| `FAILED` con `delivery_failed:*`                            | Plantilla inexistente o con valores faltantes, proveedor caído                                      | Corregir y reemitir con otra `Idempotency-Key` (un `FAILED` no se reprocesa con la misma)              |
| La emisión se queda en `QUEUED`                             | El job no corre: `BROADCAST_SCHEDULER_ENABLED=false`, motor apagado, o lock tomado por otra réplica | Habilitar el scheduler; el job reencola lo colgado tras `BROADCAST_STUCK_MINUTES`                      |
| La regla no se puede guardar (422)                          | Evento desconocido, ruta fuera del `contextSchema`, URL no permitida o tope `RULES_MAX_PER_EVENT`   | Leer el detalle del problema+json                                                                      |

## Inconsistencias conocidas

Corregidos: el proveedor `log` (ahora el arranque en production falla si un canal sólo lo tiene, salvo `ALLOW_LOG_PROVIDERS=true`; el ledger expone `simulated`), el `PENDING` huérfano (el replay lo reintenta), el broadcast de administración (acepta `Idempotency-Key` y `recipients` sale de la entrega), el upsert silencioso de layouts (exige versión) y la siembra por defecto en production (ahora `false`).

1. **Sin FK en notificaciones.** `notification.messageId` no tiene relación declarada con `message`. Es intencional para sobrevivir a la purga, pero impide integridad referencial y los joins que el ledger podría necesitar.
