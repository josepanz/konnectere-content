# Implementación de konnectere-content

Guía paso a paso: levantar en local, migrar, desplegar en Kubernetes, integrar productores por M2M y agregar un endpoint.

Referencias: [ADR 0013](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0013-migraciones-como-job-e-imagen-minima.md),
[ADR 0010 (servicio de contenido y notificaciones)](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0010-servicio-de-contenido-y-notificaciones.md),
[ADR 0004 (sesión Redis, cookie, CSRF)](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0004-sesion-redis-cookie-csrf.md).

---

## 1. Requisitos

| Herramienta           | Versión     | Para qué                                               |
| --------------------- | ----------- | ------------------------------------------------------ |
| Node.js               | `>= 24`     | Runtime.                                               |
| pnpm                  | `12.29.0`   | **Único gestor de paquetes.**                          |
| Docker Desktop        | reciente    | Stack local (opcional).                                |
| GitHub CLI (`gh`)     | autenticado | Token `read:packages` para `@konnectere/*`.            |
| `konnectere-auth-bff` | corriendo   | Sesiones para `/admin`, `/notifications/me` y `/push`. |
| `firebase-admin`      | opcional    | Sólo si se usa `PUSH_PROVIDERS=fcm` (ver build args).  |

---

## 2. Levantar en local

### 2.1 Infraestructura

```bash
cd ../konnectere-platform/compose
docker compose --profile infra --profile idp up -d   # Postgres, Redis y el IdP de desarrollo
```

### 2.2 Dependencias y configuración

```bash
cd konnectere-content
env "npm_config_//npm.pkg.github.com/:_authToken=$(gh auth token)" pnpm install
cp .env.template .env
```

En `.env`: `DATABASE_URL` a una base `konnectere_content`, `REDIS_URL` (sesiones y fan-out de SSE), `SESSION_STRATEGY` alineada con auth-bff, y los canales en `log` para desarrollo (`EMAIL_PROVIDERS=log`, `SMS_PROVIDERS=log`, `PUSH_PROVIDERS=log`).

Para probar el cifrado de auditoría (`contentPolicy: AUDIT`), definir `CONTENT_ENCRYPTION_KEYS` y `CONTENT_ENCRYPTION_ACTIVE_KEY_ID`. Generar una clave de 32 bytes:

```bash
openssl rand -base64 32
```

### 2.3 Migrar

```bash
pnpm db:migrate        # prisma migrate deploy: 2 migraciones (init y el índice de userReference)
```

No hay script `db:seed`. Al arrancar, con `SEED_DEFAULT_TEMPLATES=true` (por defecto en development/test; en production el default es `false`), se siembra el layout de `DEFAULT_BRAND_ID` y las plantillas `welcome`, `password-reset`, `generic-notice` y las de seguridad que falten (el catálogo de eventos de sistema se siembra siempre).

### 2.4 Ejecutar

```bash
pnpm dev               # tsc --watch + node --watch dist/main.js
# o: pnpm build && pnpm start
```

```bash
curl -s http://localhost:3004/api/content/v1/health
curl -s http://localhost:3004/api/content/v1/health/ready
curl -s http://localhost:3004/api/content/v1/admin/templates -H "Cookie: knx_sid=<SID>"   # con sesión de content:templates.read
```

### 2.5 Contenedor

```bash
NPM_TOKEN=$(gh auth token) docker compose up --build
```

Puerto del host `3004` → contenedor `3000`. El `docker-compose.yml` incluye `content-migrate`, del que depende la app.

### 2.6 Pruebas

```bash
pnpm lint
pnpm typecheck
pnpm test                                                   # unit y e2e con cobertura
pnpm test:integration                                       # Postgres real (TEST_DATABASE_URL); en CI, workflow Integration
pnpm exec vitest run --project e2e test/e2e/content.e2e.test.ts
```

Los e2e usan `test/support/app.ts` (sesiones de prueba con `session(...)` y cookies con `cookie(...)`) y un Redis en memoria. La suite cubre idempotencia, SSE, push, cifrado y purga.

**Pruebas contra servicios reales (CI):**

- **S3/MinIO** (`test/e2e/minio.e2e.test.ts`, job `s3-minio`): `POST /admin/images/upload-url`, PUT del objeto a la URL firmada, alta del broadcast con `imageKey` (HEAD real) y GET de `imageUrl`; incluye firma/tipo alterados (403). Se omite si no hay `TEST_S3_ENDPOINT`. A mano: `docker run -d -p 9000:9000 -e MINIO_ROOT_USER=minioadmin -e MINIO_ROOT_PASSWORD=minioadmin -e MINIO_DEFAULT_BUCKETS=knx-images bitnamilegacy/minio:2024.10.13` y luego `TEST_S3_ENDPOINT=http://127.0.0.1:9000 pnpm exec vitest run --project e2e test/e2e/minio.e2e.test.ts`. Nota: la imagen oficial `minio/minio` ya no se publica y un service container de Actions no admite el comando `server /data`, por eso se usa el servidor MinIO de Bitnami (arranca solo y crea el bucket).
- **Compatibilidad con la versión anterior** (`scripts/compat-smoke.sh`, job `compat-previous`, ADR 0013): migra una base con el esquema nuevo (imagen `migrate` recién construida), levanta la imagen publicada `PREVIOUS_VERSION` (hoy `1.4.4`, variable del job) y ejercita health, ready, `POST /internal/messages` (y replay), broadcast M2M, inbox, contador, lectura, ledger y plantillas. Las mutaciones con sesión mandan `Origin` (por defecto el de `BASE`) y la cookie CSRF con los dos nombres (`__Host-<prefijo>_csrf` y `<prefijo>_csrf`, prefijo `COOKIE_PREFIX`, `knx` por defecto), así sirve contra versiones anteriores y posteriores a bff-kit 1.15. Al publicar una versión nueva hay que subir `PREVIOUS_VERSION`.
- **FCM real — prueba manual** (no automatizable sin un proyecto Firebase): 1) crear un proyecto en Firebase, una app web y una cuenta de servicio (rol "Firebase Cloud Messaging API Admin"); 2) construir la imagen con `--build-arg WITH_FCM=true` (o usar la publicada `-fcm`) y definir `PUSH_PROVIDERS=webpush,fcm` y `FCM_CREDENTIALS_FILE=/run/secrets/fcm.json`; 3) obtener un token de registro de un cliente real (SDK web de Firebase con la VAPID key del proyecto) y registrarlo con `POST /push/subscriptions` (`kind: fcm`); 4) enviar un `POST /internal/messages` con `channel: push` y `userIds` del usuario: debe llegar la notificación al dispositivo y el mensaje quedar `ACCEPTED` en `/admin/messages`; 5) borrar el token en Firebase (o desinstalar) y reenviar: el envío debe quedar `gone` y la suscripción eliminarse; 6) tópicos (M2M con `X-Api-Key`): `POST /internal/push/topics/subscribe` con `{topic, userIds}`, luego `POST /internal/push/topics/send` con `Idempotency-Key`, comprobar la recepción y `POST /internal/push/topics/unsubscribe`.

---

## 3. Migraciones (ADR 0013)

- El runtime **no migra**. Las migraciones salen del target `migrate` (`prisma migrate deploy`), publicado como `ghcr.io/konnectere/konnectere-content-migrate`.
- En Kubernetes, el Job `k8s/components/migrate` corre antes del Deployment. Si falla, el pipeline no toca el Deployment.
- **Expandir/contraer**: el rollout convive versiones. Por ejemplo, agregar una columna nullable antes que la que la usa.
- En tablas con mucho volumen (`message`, `notification`), crear índices con cuidado en producción. La migración `20261212051500_message_user_reference_idx` ya crea el índice para el filtro `reference` del ledger.

---

## 4. Desplegar en Kubernetes con kustomize

### 4.1 Estructura

```
k8s/
  base/                            Deployment, Service, HPA, PDB, NetworkPolicy, ConfigMap, ServiceAccount, secret.example.yaml
  components/migrate/              Job de migración y NetworkPolicy (DNS y 5432)
  overlays/develop|qa|production/  resources: ../../base ; components: ../../components/migrate
```

### 4.2 Secret (fuera del repo)

Crear `konnectere-content-secrets` con las claves de `k8s/base/secret.example.yaml`. Según los canales habilitados:

| Clave                                                         | Cuándo                                        |
| ------------------------------------------------------------- | --------------------------------------------- |
| `DATABASE_URL`, `REDIS_URL`                                   | Siempre.                                      |
| `SERVICE_API_KEYS`                                            | Siempre (hash de cada productor, p. ej. CRM). |
| `CONTENT_ENCRYPTION_KEYS`, `CONTENT_ENCRYPTION_ACTIVE_KEY_ID` | Si se usa `contentPolicy: AUDIT`.             |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`                         | Si `EMAIL_PROVIDERS` incluye `smtp`.          |
| `SMS_HTTP_URL`, `SMS_HTTP_HEADERS`                            | Si `SMS_PROVIDERS` incluye `http`.            |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`                       | Si `PUSH_PROVIDERS` incluye `webpush`.        |
| `FCM_CREDENTIALS_JSON` o `FCM_CREDENTIALS_FILE`               | Si `PUSH_PROVIDERS` incluye `fcm`.            |

**No commitear valores.** Los carga el responsable del entorno.

El ConfigMap de `k8s/base` deja `SMS_PROVIDERS` y `PUSH_PROVIDERS` vacíos (canales deshabilitados: en production `log` no arranca) y `SEED_DEFAULT_TEMPLATES=true`: cada arranque siembra de forma idempotente las plantillas por defecto que falten (`welcome`, `password-reset`, `generic-notice` y las de seguridad `security-new-device` y `security-password-changed`, email e inbox) sin pisar ediciones ni recrear las desactivadas. auth-bff usa `password-reset` para el restablecimiento de contraseña. Un auth-bff con `NOTIFIER=content` exige su id `auth-bff` en `SERVICE_API_KEYS`.

### 4.3 Orden de despliegue (manual, equivalente al pipeline)

1. `kubectl delete job konnectere-content-migrate --ignore-not-found`
2. Aplicar sólo el documento `Job` del render (`kubectl kustomize k8s/overlays/<env> > "$(mktemp)"`) y `kubectl wait --for=condition=complete job/konnectere-content-migrate --timeout=300s`.
3. `kubectl apply -k k8s/overlays/<env>`
4. `kubectl rollout status deployment/konnectere-content`

El pipeline (`deploy.yml`) hace este orden. Un `apply -k` suelto aplica Job y Deployment a la vez.

### 4.4 Consideraciones de red

- **Egreso** a SMTP, al proveedor SMS, a los endpoints de push (`webpush` y `fcm`) y a Redis. Es el tráfico saliente más amplio del ecosistema: revisar la NetworkPolicy de egreso del overlay.
- **SSE**: el ingress debe permitir conexiones largas y no hacer buffering (el BFF envía `X-Accel-Buffering: no`). Verificar el timeout de lectura del ingress, o los streams se cortarán.
- **Varias réplicas**: `REDIS_URL` debe estar definido para que un evento llegue a todas las réplicas.

---

## 5. Integrarse con productores por M2M

Content **recibe** mensajes de otros servicios. Hoy el productor es `konnectere-crm-bff` (canal `inbox`, por `POST /internal/messages`).

Para agregar un productor nuevo (por ejemplo, auth-bff para correos de reset, o admin-bff para avisos):

1. **Elegir un id**, por ejemplo `auth`.
2. **Generar la clave** y su hash, y agregar `auth:<hash>` a `SERVICE_API_KEYS` de content:
   ```bash
   read -rs KEY && printf '%s' "$KEY" | sha256sum | cut -d' ' -f1 && unset KEY
   ```
3. **Enviar** con una clave estable por evento:
   ```bash
   curl -s -X POST "$CONTENT/internal/messages" \
     -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: auth-reset-<userId>-<timestamp>' \
     -H 'X-Source-Service: auth' -H 'Content-Type: application/json' \
     -d '{"channel":"email","to":"ana.perez@example.test","template":"password-reset","templateData":{"name":"Ana","link":"https://app.example.test/auth/reset-password?token=<TOKEN>"}}'
   ```
4. **Reintentos**: repetir con la **misma** `Idempotency-Key`. Si quedó `UNAVAILABLE` (o `PENDING` más viejo que `MESSAGE_PENDING_RETRY_SECONDS`), se reintenta la entrega; si quedó `ACCEPTED` o `REJECTED`, devuelve el resultado guardado (`replayed: true`).
5. **Consultar** el estado en el ledger: `GET /admin/messages?reference=<userId>` (con permiso `content:messages.read`).

> **Nota:** `konnectere-auth-bff` no tiene un proveedor de correo real (su `Notifier` es `LogNotifier`). Esta integración es el camino natural para cerrar ese hueco, pero **todavía no está implementada**. Ver `troubleshooting.md`.

Cliente de ejemplo (TypeScript, sin dependencias):

```ts
export async function sendInbox(
  baseUrl: string,
  apiKey: string,
  key: string,
  userId: string,
  title: string,
  text: string,
): Promise<number> {
  const response = await fetch(`${baseUrl}/internal/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'idempotency-key': key,
      'x-source-service': 'example',
      'x-user-reference': userId,
    },
    body: JSON.stringify({ channel: 'inbox', userIds: [userId], subject: title, text }),
    signal: AbortSignal.timeout(3000),
  });
  if (response.status >= 500) throw new Error(`content respondió ${response.status}`); // reintentar con backoff y la misma clave
  return response.status; // 201 nuevo, 200 replay, 409 contenido distinto
}
```

---

## 6. Agregar un endpoint nuevo (patrón del repo)

Patrón: **controller** (`@UseGuards` del nivel de clase y `@RequirePermissions`) → **DTO** (Zod `.strict()` + `parseOrBadRequest`) → **service** (reglas y render) → **repository** (abstracto + Prisma + fake de test) → **test e2e** con `test/support/app.ts`.

El ejemplo es **ilustrativo** (no existe en el repo). Agrega `GET /api/content/v1/admin/templates/:key/versions?channel=&locale=`, que lista las versiones de una plantilla para un canal y locale. Usa el repositorio que ya existe (`listTemplates`), así que no toca la capa de datos.

### 6.1 DTO (`src/admin/admin.controllers.ts`, junto a los otros esquemas)

```ts
const versionsQuery = z
  .object({
    channel,
    locale: z
      .string()
      .regex(/^[a-z]{2}(-[A-Za-z]{2})?$/, 'locale tipo es o es-PY')
      .optional(),
  })
  .strict();
```

`channel` ya está definido en el mismo archivo (`z.enum(['email', 'sms', 'push', 'inbox'])`).

### 6.2 Service (`src/templates/template.service.ts`)

`TemplateService` ya inyecta el repositorio como `this.repo`. Agregar:

```ts
async versions(key: string, channel: ChannelKey, locale?: string) {
  const rows = await this.repo.listTemplates({ key, channel });
  return rows.filter((row) => !locale || row.locale === locale);
}
```

`listTemplates` ya ordena por key, canal, locale y `version` descendente, así que no hace falta reordenar.

### 6.3 Controller (`src/admin/admin.controllers.ts`, `AdminTemplatesController`)

Agregar la ruta. La clase ya tiene `@UseGuards(...guards)` (sesión, permisos y CSRF) y `@ApiCookieAuth`:

```ts
@Get(':key/versions')
@RequirePermissions('content:templates.read')
@ApiOperation({ summary: 'Versiones de una plantilla por canal y locale' })
versions(@Param('key') key: string, @Query() query: unknown) {
  const { channel: ch, locale } = parseOrBadRequest(versionsQuery, query);
  return this.templates.versions(key, ch, locale);
}
```

Respuestas: `200 TemplateRecord[]` (puede estar vacío). `400` query inválida. `401` sin sesión. `403` sin `content:templates.read`.

### 6.4 Test e2e (`test/e2e/content.e2e.test.ts`)

Usando `boot`, `SID` y `session` del archivo y de `test/support/app.ts`:

```ts
it('versions: lista versiones por canal y locale, de la más nueva a la más vieja', async () => {
  const t = await boot({ sessions: [session(SID, 'user-1', ['content:templates.read'])] });
  const api = request(t.app.getHttpServer());

  const res = await api
    .get(`${P}/admin/templates/password-reset/versions?channel=email&locale=es`)
    .set('Cookie', cookie(SID))
    .expect(200);
  expect(res.body.every((row: { locale: string }) => row.locale === 'es')).toBe(true);
  expect(res.body.map((row: { version: number }) => row.version)).toEqual(
    [...res.body.map((row: { version: number }) => row.version)].sort((a, b) => b - a),
  );

  await api
    .get(`${P}/admin/templates/password-reset/versions?channel=fax`)
    .set('Cookie', cookie(SID))
    .expect(400);
});
```

> `boot`, `request`, `P`, `SID`, `cookie` y `session` son los helpers del archivo y de `test/support/app.ts`. Ajustar la firma de `boot` al archivo real antes de copiar.

Ejecutar:

```bash
pnpm exec vitest run --project e2e test/e2e/content.e2e.test.ts
pnpm lint && pnpm typecheck
```

Antes del PR: agregar el endpoint a `docs/guide/endpoints.md` (índice, sección y conteo) y usar un commit `feat:` (Conventional Commits).

---

## 7. Decisiones de diseño de la mensajería avanzada

### 7.1 Resolución de miembros por jerarquía: puerto y adaptadores

`RecipientResolver` (`src/targeting/recipient-resolver.ts`) es el puerto; el adaptador se elige con `RECIPIENT_RESOLVER`.

- **Revisión de auth-bff (API interna M2M):** expone `GET /internal/users`, `GET /internal/users/:id` y la administración de usuarios/roles/permisos, pero el modelo de usuario (`user`, `user_identity`, `role`) **no tiene tenant, grupo ni unidad**, y no hay endpoint de "miembros de una unidad". No existe, por lo tanto, un adaptador `auth-bff` honesto: la jerarquía es un dato del dominio de negocio, no de la identidad.
- **`claims` (por defecto):** content guarda en `known_user` los atributos `tenantId`, `groupId`, `unitId` que cualquier BFF le informa por `PUT /internal/users/attributes` (idempotente, parcial, hasta 1000). Resuelve con una consulta indexada (`known_user(tenantId, groupId, unitId)`). Limitación: sólo conoce a los usuarios que alguien le informó; no es un directorio autoritativo.
- **`http`:** delega en un directorio propio: `POST RECIPIENT_HTTP_URL` con `{type, selectors}`; responde `{userIds:[…]}` (validado y acotado por `RECIPIENT_MAX`). Pensado para equipos que ya tienen el árbol organizacional en otro sistema. Los destinos `USER` nunca consultan al directorio.
- Con `permission` el resultado es la **intersección** con los usuarios vistos que tienen ese permiso (`platform:admin` los cubre a todos).
- Los anuncios evalúan el destino **por usuario** al listar (`matchesTarget` sobre los atributos conocidos), por lo que dependen del adaptador `claims` (o de que el directorio externo también informe atributos a content).

### 7.2 Programación segura entre réplicas

`BroadcastService.runDue()` corre desde `JobsService` bajo `pg_try_advisory_xact_lock(7340113)`: una réplica a la vez. Además cada broadcast se **reclama** con `UPDATE … SET status='SENDING' WHERE status='SCHEDULED' AND active AND publishAt<=now AND deletedAt IS NULL`, de modo que aunque dos procesos corrieran a la vez sólo uno gana. Las notificaciones tienen **único `(broadcastId, userId)`** y se insertan con `skipDuplicates`: reenviar un broadcast tras una caída no duplica nada. Un `SENDING` sin avance durante `BROADCAST_STUCK_MINUTES` vuelve a `SCHEDULED`. Un envío con `publishAt` inmediato se ejecuta en la misma petición; con audiencias muy grandes conviene programarlo con un `publishAt` unos segundos en el futuro.

Se eligió reclamo condicional + advisory lock y no un outbox aparte porque el propio `broadcast` actúa como outbox (estado + `publishAt`) y la idempotencia por usuario cubre la entrega al menos una vez.

### 7.3 Migración compatible (ADR 0013)

`20261213100000_messaging_v2` sólo **agrega** (tablas, columnas nulas o con default, índices); no renombra ni borra. Los pods de la versión anterior siguen funcionando con el esquema nuevo: sus `INSERT` en `notification`/`message`/`push_subscription`/`known_user` no mencionan las columnas nuevas (nulas o con default `hidden=false`), y el único índice único nuevo (`notification(broadcastId, userId)`) no afecta filas con `broadcastId` nulo. Efecto aceptado durante el rollout: un pod viejo no filtra `hidden`/`expireAt` al listar. Como el Job de migración corre antes del despliegue, no hay ventana sin esquema. Rollback: la app anterior es compatible; las tablas nuevas quedan sin uso. Esta compatibilidad **se verifica en CI** con la imagen publicada anterior (job `compat-previous`, ver §2.6).

### 7.4 Imágenes

Puerto `ImageStorage` con adaptadores `S3ImageStorage` (SigV4 por query string implementado con `node:crypto`, sin SDK; verificado contra el vector oficial de AWS), `LocalImageStorage` (desarrollo; confinado a su raíz) y `DisabledImageStorage`. La subida es directa del navegador al storage con una URL que ata método, clave, **tipo y tamaño exactos**; el servicio sólo emite claves `images/<uuid>.<ext>` y valida existencia, tipo y tamaño al adjuntar. El inbox recibe `imageUrl` firmada de corta duración (nunca la clave).

### 7.5 Eventos, preferencias y dispositivo nuevo

`EventDefinition` define canales por defecto y plantilla por canal; `NotificationPreference` guarda sólo lo que el usuario desactivó. Los eventos `mandatory` ignoran las preferencias (y la API las rechaza). **Dispositivo nuevo:** la detección y el endpoint (`POST /internal/security/device-seen`) viven en content; auth-bff lo llama tras cada login exitoso (best-effort, sin bloquear el login) con una huella derivada del user-agent y un id de dispositivo en cookie, e IP enmascarada; content decide si alertar. El cambio de contraseña dispara `security.password-changed` por `POST /internal/notify-user/event`. Con `SEED_DEFAULT_TEMPLATES=true` se siembran también las plantillas `security-new-device`/`security-password-changed`; el catálogo de eventos de sistema se siembra siempre al arrancar.

**Inbox en vivo:** al desactivar, reactivar o borrar un broadcast ya enviado, las notificaciones se ocultan/muestran y se emite `unread-count` por SSE a cada destinatario, de modo que el contador de la campana se actualiza sin recargar.

### 7.6 Push

- **Dispositivo compartido:** `addPushSubscription` borra las suscripciones del mismo `target` de otros usuarios en la misma transacción (antes dos usuarios del mismo navegador recibían ambas notificaciones).
- **Logout:** `POST /push/subscriptions/unsubscribe` (`session`/`device`/`all`). Quien cierra la sesión es el shell: debe llamarlo **antes** de destruirla.
- **FCM:** sigue siendo opcional (`firebase-admin` como `optionalDependency`, imagen `-fcm`). Los tópicos (`send`, `subscribe`, `unsubscribe`) están en el proveedor `fcm`; sin él los endpoints responden **503**.

### 7.7 Montaje del inbox en el shell

La campana, los popups de login y las preferencias los exporta `konnectere-content-web` (`NotificationBell`, `LoginAnnouncements`, `NotificationPreferences`); montarlos en el shell queda a cargo del orquestador (ver la guía de content-web). El panel de notificaciones que el shell ya trae no conoce `actionLabel`/`actionUrl`, imágenes firmadas ni anuncios.

---

## 8. Auditoría: activar, probar y operar

Variables, tablas y evento: [configuracion.md sección 16](./configuracion.md#16-auditoría-de-datos-y-eventos-opcional).

### 8.1 Cómo está cableado

```mermaid
flowchart LR
  REQ[Request mutante] --> INT[DataAuditInterceptor: actor, motivo, traza, IP, UA]
  INT --> SVC[Servicios y repositorios]
  SVC --> PRISMA["PrismaBase.prisma = auditPrisma(PrismaClient): set_config knx.* en la transacción"]
  PRISMA --> TRG[Trigger fn_knx_data_audit]
  TRG --> LOG[(data_audit_log)]
  GRD[PermissionsGuard 403] --> OBX[(audit_event_outbox)]
  LOG --> RLY[DataAuditRelay]
  OBX --> DSP[AuditEventDispatcher]
  RLY --> ADM[admin-bff /internal/data-changes]
  DSP --> ADM2[admin-bff /internal/audit-events]
```

- `PrismaBase` (`src/repository/prisma-base.ts`) crea el cliente con `auditPrisma`; `PrismaMessagingRepository` comparte ese cliente, así que repositorios de contenido y de mensajería avanzada quedan cubiertos (incluidas las `$transaction` interactivas).
- `auditWiring` (`src/audit/audit-wiring.ts`) monta `DataAuditModule.forRoot` con ese mismo cliente (un solo pool) y el job de ancla. Con un repositorio que no es Prisma (tests en memoria) los endpoints de auditoría responden con error al usarse y no hay nada más activo.
- Las rutas de sesión usan guards por controlador (no hay `APP_GUARD` de CSRF), por lo que `POST /internal/data-audit/verify` (M2M) no necesita excepciones.
- **Las operaciones de modelo de Prisma son perezosas**: dentro de un servicio bajo el interceptor el `await` ocurre en el contexto; si se devuelve una `PrismaPromise` sin esperar desde un callback de `runWithAuditContext`, se ejecuta fuera del contexto. Usar `async () => await prisma.x.update(...)`; para jobs, `withAuditContext(prisma, { actor: 'job:<nombre>', source: 'job' }, (tx) => ...)`.

### 8.2 Activar en un ambiente

1. Aplicar la migración `*_data_audit` (`pnpm db:migrate`; en Kubernetes la corre el Job). Es aditiva y compatible con la versión anterior (el job `compat-previous` lo comprueba).
2. `DATA_AUDIT_ENABLED=true` y `AUDIT_SOURCE_ID=content` (ya en el ConfigMap); la clave de admin-bff debe estar en `SERVICE_API_KEYS`.
3. Para centralizar: hash de una clave con id `content` en `SERVICE_API_KEYS` de admin-bff; la clave en claro en el Secret (`DATA_AUDIT_RELAY_API_KEY`, `AUDIT_EVENTS_API_KEY`); `DATA_AUDIT_RELAY_*` y `AUDIT_EVENTS_*` del ConfigMap. Sin clave, admin-bff responde 401 y el relay/outbox reintentan con backoff.
4. La NetworkPolicy permite el egress a admin-bff (puerto 3000).
5. Comprobar: `curl -H "X-Api-Key: $KEY" "$BASE/api/content/v1/internal/data-audit?table=layout&limit=5"` y `curl -X POST -H "X-Api-Key: $KEY" -H 'content-type: application/json' -d '{}' "$BASE/api/content/v1/internal/data-audit/verify"` (`ok: true`).

### 8.3 Auditar una tabla nueva

1. `pnpm exec knx-audit fields`; en este repo `created_at`/`created_by` van como `auditCreatedAt`/`auditCreatedBy` con `@map` (el modelo ya tiene `createdAt`/`createdBy`).
2. `knx-audit migration --tables <tabla> --volatile <tabla>=updatedAt` (nombres de columna de la base, camelCase aquí). En Windows el binario no imprime ni escribe (compara mal la URL del módulo): usar `node -e "import('./node_modules/@konnectere/bff-kit/dist/cli.js').then(m => process.stdout.write(m.runCli([...])))"`.
3. `pnpm exec prisma format`, `pnpm typecheck`, `pnpm db:migrate` y un caso en `test/integration/data-audit.int.test.ts`.

### 8.4 Pruebas

`test/integration/data-audit.int.test.ts` (workflow `Integration`, Postgres 18 con las migraciones aplicadas; **sin skips**: con `CI=true` y sin `TEST_DATABASE_URL` falla) arranca la app completa con los repositorios Prisma reales: crear/actualizar un layout por HTTP deja actor, motivo, traza, IP y user-agent; endpoints internos M2M (listado, verify); los jobs quedan como `system:konnectere-content`; y `PERMISSION_DENIED` llega al outbox. `pnpm test` corre solo `unit` y `e2e` (en memoria).
