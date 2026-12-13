# Endpoints de konnectere-content

Referencia de **todos** los endpoints HTTP, extraída de `src/admin/admin.controllers.ts`, `src/messages/internal.controller.ts`, `src/notifications/me.controller.ts`, `src/notifications/push.controller.ts`, `src/health/health.controller.ts` y los DTOs (`src/messages/message.dto.ts`, `src/notifications/*.ts`). Total: **27 endpoints**: 14 de administración, 2 M2M, 6 de notificaciones del usuario, 3 de push y 2 de health.

## Convenciones comunes

| Tema          | Regla (según el código)                                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prefijo       | `/api/content/v1`.                                                                                                                                                                                                                                                                    |
| Autenticación | Tres superficies: **sesión** (`knx_sid`) en `/admin/*` y `/notifications/me*` y `/push/*`; **M2M** (`X-Api-Key`) en `/internal/*`; **públicas** en `/health*`.                                                                                                                        |
| Permisos      | `@RequirePermissions` en modo **any**; `platform:admin` satisface todo. Sin permiso: **403** `Permisos insuficientes`. Permisos: `content:templates.read                                                                                                                              | write`, `content:messages.read`, `content:messages.read-content`, `content:notifications.send`. |
| CSRF          | Métodos no seguros de sesión exigen `X-CSRF-Token` = cookie `knx_csrf`. Sin él: **403**.                                                                                                                                                                                              |
| M2M           | `ServiceAuthGuard`: sin `X-Api-Key`: **401** `API key requerida`; inválida: **401** `API key inválida`. Sin CSRF, sin rate limit.                                                                                                                                                     |
| Idempotencia  | `POST /internal/messages` y `POST /internal/notifications/broadcast` **exigen** `Idempotency-Key` (8–128 caracteres `[A-Za-z0-9._:-]`). La clave es única por **(llamador, clave)**. Repetir con el mismo contenido devuelve `200` con `replayed: true`; con otro contenido: **409**. |
| Errores       | `application/problem+json`. Validación Zod: **400** con `errors`.                                                                                                                                                                                                                     |
| Rate limit    | Por IP: `RATE_LIMIT_MAX` por `RATE_LIMIT_TTL_SECONDS` (300 / 60 s por defecto). `/internal/*`, `/notifications/me/stream` y `/health` no tienen límite.                                                                                                                               |
| Cabeceras     | `X-Service-Version` en todas las respuestas. `X-Request-Id` propagado; en M2M se registra como `requestId`.                                                                                                                                                                           |
| Paginación    | Cursor opaco base64url (`cursor`, `nextCursor`). `limit` 1–100.                                                                                                                                                                                                                       |

Cabeceras de trazabilidad en M2M (opcionales): `X-Source-Service` (`^[A-Za-z0-9._-]{1,64}$`; por defecto, el id de la clave), `X-User-Reference` (≤ 128, sin caracteres de control; quién originó el mensaje) y `X-Request-Id`.

> Ejemplos con valores ficticios. `<SID>`, `<CSRF>`, `<API_KEY>` son placeholders.

```bash
export CONTENT=http://localhost:3004/api/content/v1
export SID='<SID>'
export CSRF='<CSRF>'
export API_KEY='<API_KEY>'
export H_COOKIE="Cookie: knx_sid=$SID; knx_csrf=$CSRF"
export H_CSRF="X-CSRF-Token: $CSRF"
```

## Índice

**Administración de plantillas y layouts (`content:templates.*`)**

1. [GET /admin/templates](#1-get-apicontentv1admintemplates)
2. [GET /admin/templates/:id](#2-get-apicontentv1admintemplatesid)
3. [POST /admin/templates](#3-post-apicontentv1admintemplates)
4. [PUT /admin/templates/:id](#4-put-apicontentv1admintemplatesid)
5. [DELETE /admin/templates/:id](#5-delete-apicontentv1admintemplatesid)
6. [POST /admin/templates/preview](#6-post-apicontentv1admintemplatespreview)
7. [POST /admin/templates/:key/preview](#7-post-apicontentv1admintemplateskeypreview)
8. [GET /admin/layouts](#8-get-apicontentv1adminlayouts)
9. [POST /admin/layouts](#9-post-apicontentv1adminlayouts)
10. [PUT /admin/layouts/:id](#10-put-apicontentv1adminlayoutsid)
11. [DELETE /admin/layouts/:id](#11-delete-apicontentv1adminlayoutsid)

**Ledger y broadcast de administración (`content:messages.read`, `content:notifications.send`)** 12. [GET /admin/messages](#12-get-apicontentv1adminmessages) 13. [GET /admin/messages/:id](#13-get-apicontentv1adminmessagesid) 14. [POST /admin/notifications/broadcast](#14-post-apicontentv1adminnotificationsbroadcast)

**M2M (`X-Api-Key`)** 15. [POST /internal/messages](#15-post-apicontentv1internalmessages) 16. [POST /internal/notifications/broadcast](#16-post-apicontentv1internalnotificationsbroadcast)

**Notificaciones del usuario (sesión)** 17. [GET /notifications/me](#17-get-apicontentv1notificationsme) 18. [GET /notifications/me/unread-count](#18-get-apicontentv1notificationsmeunread-count) 19. [GET /notifications/me/stream (SSE)](#19-get-apicontentv1notificationsmestream-sse) 20. [POST /notifications/me/read-all](#20-post-apicontentv1notificationsmeread-all) 21. [POST /notifications/me/:id/read](#21-post-apicontentv1notificationsmeidread) 22. [DELETE /notifications/me/:id](#22-delete-apicontentv1notificationsmeid)

**Push (sesión)** 23. [GET /push/vapid-public-key](#23-get-apicontentv1pushvapid-public-key) 24. [POST /push/subscriptions](#24-post-apicontentv1pushsubscriptions) 25. [DELETE /push/subscriptions/:id](#25-delete-apicontentv1pushsubscriptionsid)

**Health** 26. [GET /health](#26-get-apicontentv1health) 27. [GET /health/ready](#27-get-apicontentv1healthready)

---

## Administración de plantillas y layouts

Una **plantilla** se identifica por `key` + `channel` (`email`, `sms`, `push`, `inbox`) + `locale` (`es`, `es-PY`). Cada `POST` crea una **versión nueva** (`version` = máxima + 1). El render usa la versión activa más alta. Los textos usan `{{variable}}` con los datos de `templateData`.

### 1. GET /api/content/v1/admin/templates

- **Permiso:** `content:templates.read`.
- **Query:** `key` (opcional), `channel` (opcional, `email`|`sms`|`push`|`inbox`; si es inválido: **400**).
- **Respuesta:** `200 TemplateRecord[]` ordenado por key, canal, locale y versión descendente. Lista **todas las versiones**.

```bash
curl -s "$CONTENT/admin/templates?key=password-reset&channel=email" -H "$H_COOKIE"
```

```json
[
  {
    "id": "0195d100-0000-7000-8000-000000000003",
    "key": "password-reset",
    "channel": "email",
    "locale": "es",
    "version": 2,
    "subject": "Restablecé tu contraseña",
    "bodyHtml": "<p>Hola {{name}}</p>",
    "bodyText": "Hola {{name}}",
    "active": true,
    "createdAt": "2026-12-01T10:00:00.000Z"
  }
]
```

### 2. GET /api/content/v1/admin/templates/:id

- **Permiso:** `content:templates.read`. **Path:** UUID. **404** `Plantilla no encontrada`.

```bash
curl -s "$CONTENT/admin/templates/0195d100-0000-7000-8000-000000000003" -H "$H_COOKIE"
```

```json
{
  "id": "0195d100-0000-7000-8000-000000000003",
  "key": "password-reset",
  "channel": "email",
  "locale": "es",
  "version": 2,
  "subject": "Restablecé tu contraseña",
  "bodyHtml": "<p>Hola {{name}}</p>",
  "bodyText": "Hola {{name}}",
  "active": true,
  "createdAt": "2026-12-01T10:00:00.000Z"
}
```

### 3. POST /api/content/v1/admin/templates

- **Permiso:** `content:templates.write`. **CSRF:** sí.
- **Body** (`.strict()`):

| Campo      | Tipo           | Req.        | Validación                                   |
| ---------- | -------------- | ----------- | -------------------------------------------- |
| `key`      | string         | sí          | `^[a-z0-9][a-z0-9-]{0,99}$`.                 |
| `channel`  | enum           | sí          | `email`, `sms`, `push`, `inbox`.             |
| `locale`   | string         | sí          | `^[a-z]{2}(-[A-Za-z]{2})?$` (`es`, `es-PY`). |
| `subject`  | string \| null | condicional | ≤ 998. **Obligatorio en `email`**.           |
| `bodyHtml` | string \| null | no          | ≤ 200000.                                    |
| `bodyText` | string         | sí          | 1–50000.                                     |
| `active`   | boolean        | no          | —                                            |

- **Respuesta:** `201` plantilla con la nueva `version`. **400** validación (incluye `email requiere subject`).

```bash
curl -s -X POST "$CONTENT/admin/templates" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"key":"welcome","channel":"inbox","locale":"es","bodyText":"Bienvenido, {{name}}","active":true}'
```

```json
{
  "id": "0195d100-0000-7000-8000-000000000010",
  "key": "welcome",
  "channel": "inbox",
  "locale": "es",
  "version": 1,
  "subject": null,
  "bodyHtml": null,
  "bodyText": "Bienvenido, {{name}}",
  "active": true,
  "createdAt": "2026-12-12T15:00:00.000Z"
}
```

### 4. PUT /api/content/v1/admin/templates/:id

- **Permiso:** `content:templates.write`. **CSRF:** sí.
- **Body:** parcial (`subject`, `bodyHtml`, `bodyText`, `active`), `.strict()`.
- **Efecto:** **edita en el lugar** la misma versión (no crea una nueva). Para cambiar el contenido de forma trazable, crear una versión con `POST`.
- **Respuesta:** `200` plantilla. **404** `Plantilla no encontrada`.

```bash
curl -s -X PUT "$CONTENT/admin/templates/0195d100-0000-7000-8000-000000000010" -H "$H_COOKIE" -H "$H_CSRF" \
  -H 'Content-Type: application/json' -d '{"bodyText":"¡Bienvenido, {{name}}!"}'
```

```json
{
  "id": "0195d100-0000-7000-8000-000000000010",
  "key": "welcome",
  "channel": "inbox",
  "locale": "es",
  "version": 1,
  "subject": null,
  "bodyHtml": null,
  "bodyText": "¡Bienvenido, {{name}}!",
  "active": true,
  "createdAt": "2026-12-12T15:00:00.000Z"
}
```

### 5. DELETE /api/content/v1/admin/templates/:id

- **Permiso:** `content:templates.write`. **CSRF:** sí. **Respuesta:** `204`. **404** `... no encontrada`.

```bash
curl -i -X DELETE "$CONTENT/admin/templates/0195d100-0000-7000-8000-000000000010" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

### 6. POST /api/content/v1/admin/templates/preview

- **Permiso:** `content:templates.read`. **CSRF:** sí. **No persiste nada.**
- **Body:** `channel` (default `email`), `locale?`, `brandId?` (≤ 64), `subject?` (≤ 998), `html?` (≤ 200000), `text?` (≤ 50000), `templateData` (objeto, default `{}`). Reglas: el borrador requiere `text` (en `email` alcanza con `html`) y `subject` en email.
- **Respuesta:** `200` con el contenido renderizado (`subject`, `html`, `text`, `templateKey`, `templateVersion`, `locale`). Aplica el layout de la marca `brandId` (o la de `DEFAULT_BRAND_ID`).

```bash
curl -s -X POST "$CONTENT/admin/templates/preview" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"channel":"email","subject":"Hola {{name}}","html":"<p>Hola {{name}}</p>","text":"Hola {{name}}","templateData":{"name":"Ana"}}'
```

```json
{
  "subject": "Hola Ana",
  "html": "<!doctype html>…<p>Hola Ana</p>…",
  "text": "Hola Ana",
  "templateKey": "",
  "templateVersion": 0,
  "locale": "es"
}
```

### 7. POST /api/content/v1/admin/templates/:key/preview

- **Permiso:** `content:templates.read`. **CSRF:** sí. **Path:** `key` de una plantilla existente.
- **Body:** `channel` (default `email`), `locale?`, `brandId?`, `data` (objeto, default `{}`).
- **Respuesta:** `200` renderizado de la versión activa. Si no hay plantilla activa para el key/canal, prueba el locale por defecto; si tampoco existe, **422**. Los errores de render también son **422**.

```bash
curl -s -X POST "$CONTENT/admin/templates/password-reset/preview" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"channel":"email","locale":"es","data":{"name":"Ana","link":"https://app.example.test/reset?token=ejemplo"}}'
```

```json
{
  "subject": "Restablecé tu contraseña",
  "html": "<!doctype html>…Hola Ana…",
  "text": "Hola Ana …",
  "templateKey": "password-reset",
  "templateVersion": 2,
  "locale": "es"
}
```

### 8. GET /api/content/v1/admin/layouts

- **Permiso:** `content:templates.read`. **Respuesta:** `200 Layout[]` (una por `brandId`).

```bash
curl -s "$CONTENT/admin/layouts" -H "$H_COOKIE"
```

```json
[
  {
    "id": "0195d200-0000-7000-8000-000000000001",
    "brandId": "default",
    "name": "Konnectere",
    "headerHtml": "<h1>Konnectere</h1>",
    "footerHtml": "",
    "primaryColor": "#2563eb",
    "backgroundColor": "#f4f4f5",
    "textColor": "#18181b"
  }
]
```

### 9. POST /api/content/v1/admin/layouts

- **Permiso:** `content:templates.write`. **CSRF:** sí.
- **Efecto:** crea el layout de la marca (`201`). Si la marca **ya tiene** layout, reemplazarlo exige la versión: header `If-Match: "<version>"` o campo `version` del body. Sin ella `428`; si cambió desde que se leyó, `409`. Cada actualización incrementa `version`.
- **Body** (`.strict()`):

| Campo             | Tipo      | Req.                 | Validación                                                     |
| ----------------- | --------- | -------------------- | -------------------------------------------------------------- |
| `brandId`         | string    | sí                   | `^[a-z0-9][a-z0-9-]{0,63}$`.                                   |
| `name`            | string    | sí                   | 1–100.                                                         |
| `headerHtml`      | string    | no (`""`)            | ≤ 20000.                                                       |
| `footerHtml`      | string    | no (`""`)            | ≤ 20000.                                                       |
| `primaryColor`    | `#rrggbb` | no (`#2563eb`)       | —                                                              |
| `backgroundColor` | `#rrggbb` | no (`#f4f4f5`)       | —                                                              |
| `textColor`       | `#rrggbb` | no (`#18181b`)       | —                                                              |
| `version`         | int ≥ 1   | sólo para reemplazar | Versión leída del layout existente (alternativa a `If-Match`). |

- **Respuesta:** `201` layout (con `version`).

```bash
curl -s -X POST "$CONTENT/admin/layouts" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"brandId":"partners","name":"Partners","primaryColor":"#0f766e"}'
```

```json
{
  "id": "0195d200-0000-7000-8000-000000000002",
  "brandId": "partners",
  "name": "Partners",
  "headerHtml": "",
  "footerHtml": "",
  "primaryColor": "#0f766e",
  "backgroundColor": "#f4f4f5",
  "textColor": "#18181b"
}
```

### 10. PUT /api/content/v1/admin/layouts/:id

> `If-Match` o `version` son **opcionales** aquí (compatibilidad con clientes previos): si se envían se verifican (`409` si cambió) y la actualización incrementa `version`.

- **Permiso:** `content:templates.write`. **CSRF:** sí. **Body:** parcial de `POST` **sin** `brandId`. **404** `Layout no encontrado`.

```bash
curl -s -X PUT "$CONTENT/admin/layouts/0195d200-0000-7000-8000-000000000002" -H "$H_COOKIE" -H "$H_CSRF" \
  -H 'Content-Type: application/json' -d '{"footerHtml":"<p>Soporte: soporte@example.test</p>"}'
```

```json
{
  "id": "0195d200-0000-7000-8000-000000000002",
  "brandId": "partners",
  "name": "Partners",
  "headerHtml": "",
  "footerHtml": "<p>Soporte: soporte@example.test</p>",
  "primaryColor": "#0f766e",
  "backgroundColor": "#f4f4f5",
  "textColor": "#18181b"
}
```

### 11. DELETE /api/content/v1/admin/layouts/:id

- **Permiso:** `content:templates.write`. **CSRF:** sí. **Respuesta:** `204`. **404**.

```bash
curl -i -X DELETE "$CONTENT/admin/layouts/0195d200-0000-7000-8000-000000000002" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

---

## Ledger y broadcast de administración

### 12. GET /api/content/v1/admin/messages

- **Permiso:** `content:messages.read`.

| Query           | Tipo   | Validación                                                    |
| --------------- | ------ | ------------------------------------------------------------- |
| `status`        | enum   | `PENDING`, `ACCEPTED`, `REJECTED`, `UNAVAILABLE`.             |
| `channel`       | enum   | `email`, `sms`, `push`, `inbox`.                              |
| `sourceService` | string | 1–64.                                                         |
| `reference`     | string | 1–128. Filtra por `userReference` (quién originó el mensaje). |
| `from`, `to`    | fecha  | ISO 8601.                                                     |
| `cursor`        | string | ≤ 512.                                                        |
| `limit`         | number | 1–100 (20).                                                   |

- **Respuesta:** `200 { items, nextCursor }`. Cada item: `id`, `channel`, `provider`, `status`, `sourceService`, `userReference`, `requestId`, `recipient` (**enmascarado**), `templateKey`, `contentPolicy`, `hasContent`, `contentExpiresAt`, `error`, `createdAt`, `updatedAt`. **No** incluye el contenido.

```bash
curl -s "$CONTENT/admin/messages?channel=email&status=REJECTED&limit=5" -H "$H_COOKIE"
```

```json
{
  "items": [
    {
      "id": "0195d300-0000-7000-8000-000000000001",
      "channel": "email",
      "provider": null,
      "status": "REJECTED",
      "sourceService": "auth",
      "userReference": null,
      "requestId": "req-3c1f2e9a",
      "recipient": "a***@example.test",
      "templateKey": "password-reset",
      "contentPolicy": "NONE",
      "hasContent": false,
      "contentExpiresAt": null,
      "error": "sin proveedor de correo",
      "createdAt": "2026-12-12T14:00:00.000Z",
      "updatedAt": "2026-12-12T14:00:00.200Z"
    }
  ],
  "nextCursor": null
}
```

### 13. GET /api/content/v1/admin/messages/:id

- **Permiso:** `content:messages.read`. **Contenido:** sólo con `content:messages.read-content` y si el mensaje es `contentPolicy: AUDIT` (cifrado con `CONTENT_ENCRYPTION_KEYS`). Sin ese permiso, el campo `content` no aparece.
- **Respuesta:** `200` (summary, más `content` si corresponde). **404** `Mensaje no encontrado`.

```bash
curl -s "$CONTENT/admin/messages/0195d300-0000-7000-8000-000000000001" -H "$H_COOKIE"
```

```json
{
  "id": "0195d300-0000-7000-8000-000000000001",
  "channel": "email",
  "provider": null,
  "status": "REJECTED",
  "sourceService": "auth",
  "recipient": "a***@example.test",
  "templateKey": "password-reset",
  "contentPolicy": "NONE",
  "hasContent": false,
  "error": "sin proveedor de correo"
}
```

### 14. POST /api/content/v1/admin/notifications/broadcast

- **Permiso:** `content:notifications.send`. **CSRF:** sí.
- **Body** (`.strict()`):

| Campo           | Tipo              | Req.        | Validación                                                                         |
| --------------- | ----------------- | ----------- | ---------------------------------------------------------------------------------- |
| `title`         | string            | sí          | 1–200, sin saltos de línea.                                                        |
| `body`          | string            | sí          | 1–5000.                                                                            |
| `category`      | string            | no          | 1–64.                                                                              |
| `severity`      | enum              | no          | `info`, `success`, `warning`, `error`.                                             |
| `link`          | string            | no          | ≤ 2000.                                                                            |
| `data`          | objeto            | no          | —                                                                                  |
| `userIds`       | string[]          | condicional | 1–1000 elementos, cada uno 1–128. **Exactamente uno** de `userIds` o `permission`. |
| `permission`    | string            | condicional | 3–128. Destinatarios: usuarios **vistos** por content con ese permiso.             |
| `contentPolicy` | `NONE` \| `AUDIT` | no          | —                                                                                  |

- **Efecto:** crea un mensaje `inbox` por la misma vía que `/internal/messages`, con la clave del header opcional `Idempotency-Key` (8–128 caracteres, única por administrador): un reintento con la misma clave **no duplica** el broadcast y responde `200` con `replayed: true`. Sin el header se genera una clave (`admin-<uuid>`) y cada llamada crea un broadcast nuevo. `recipients` es la cantidad resuelta **en la entrega** (en un replay se informa la actual).
- **Respuesta:** `201` `{ ...mensaje, recipients }`.

```bash
curl -s -X POST "$CONTENT/admin/notifications/broadcast" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"title":"Mantenimiento","body":"El sábado habrá una ventana de mantenimiento.","severity":"warning","permission":"crm:contacts.read"}'
```

```json
{
  "id": "0195d300-0000-7000-8000-000000000002",
  "channel": "inbox",
  "status": "ACCEPTED",
  "provider": "inbox",
  "idempotencyKey": "admin-0195d300-0000-7000-8000-0000000000aa",
  "error": null,
  "replayed": false,
  "createdAt": "2026-12-12T15:10:00.000Z",
  "updatedAt": "2026-12-12T15:10:00.050Z",
  "recipients": 14
}
```

---

## M2M (`/internal/*`)

Estos endpoints usan `ServiceAuthGuard`. Consumidores: `konnectere-crm-bff` (notificaciones de deals y actividades vencidas). Sin sesión ni CSRF.

### 15. POST /api/content/v1/internal/messages

- **Headers:** `X-Api-Key` (req.), `Idempotency-Key` (req., 8–128), `X-Source-Service` (opt.), `X-User-Reference` (opt.), `X-Request-Id` (opt.).
- **Body** (`.strict()`):

| Campo           | Tipo              | Req.        | Validación                                                                            |
| --------------- | ----------------- | ----------- | ------------------------------------------------------------------------------------- |
| `channel`       | enum              | sí          | `email`, `sms`, `push`, `inbox`.                                                      |
| `to`            | string            | condicional | Email (`email`) o teléfono (`sms`). **No** con `userIds`/`permission` en email y sms. |
| `userIds`       | string[]          | condicional | `push` e `inbox`: 1–1000. Exclusivo con `permission`.                                 |
| `permission`    | string            | condicional | `push` e `inbox`: 3–128.                                                              |
| `template`      | string            | condicional | 1–100. Excluyente con contenido directo.                                              |
| `templateData`  | objeto            | no          | Datos del render.                                                                     |
| `locale`        | string            | no          | 2–10.                                                                                 |
| `subject`       | string            | condicional | 1–998, sin saltos. **Requerido en email directo** y en push/inbox directo.            |
| `body`          | string            | condicional | 1–200000 (HTML en email; texto en push/inbox).                                        |
| `text`          | string            | condicional | 1–20000. Requerido en sms directo.                                                    |
| `brandId`       | string            | no          | 1–64.                                                                                 |
| `category`      | string            | no          | 1–64 (inbox).                                                                         |
| `severity`      | enum              | no          | `info`, `success`, `warning`, `error`.                                                |
| `link`          | string            | no          | ≤ 2000.                                                                               |
| `data`          | objeto            | no          | —                                                                                     |
| `contentPolicy` | `NONE` \| `AUDIT` | no          | `AUDIT` requiere `CONTENT_ENCRYPTION_KEYS` (**422** si no).                           |

- **Reglas:** `template` **o** contenido directo, no ambos. Email: `to` válido y, sin plantilla, `subject` y `body`/`text`. SMS: `to` con formato de teléfono y, sin plantilla, `text`. Push/inbox: `userIds` **o** `permission`, y `subject` (título) más `text` o `body` si no hay plantilla.
- **Respuesta:** `201 MessageResult` (nuevo) o `200` (replay con `replayed: true`).
  - `status`: `PENDING` · `ACCEPTED` · `REJECTED` · `UNAVAILABLE`. `UNAVAILABLE` (fallo transitorio) se **reintenta** al repetir la misma clave; también un `PENDING` más viejo que `MESSAGE_PENDING_RETRY_SECONDS` (el proceso cayó entre el INSERT y el UPDATE).
  - `simulated`: `true` si lo atendió el proveedor `log` (quedó en el ledger pero **no salió** a nadie).
- **Errores:** `400` validación · `401` clave · `409` la clave ya se usó con otro contenido · `422` plantilla inexistente o render fallido, o `AUDIT` sin claves de cifrado.

```bash
curl -s -X POST "$CONTENT/internal/messages" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: crm-deal-assigned-0001' \
  -H 'X-Source-Service: crm' -H 'X-User-Reference: 0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"inbox","userIds":["0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d"],"subject":"Se te asignó un deal","text":"Piloto Globex","category":"crm","severity":"info","link":"/deals/0195c400-0000-7000-8000-000000000010"}'
```

```json
{
  "id": "0195d300-0000-7000-8000-000000000003",
  "channel": "inbox",
  "status": "ACCEPTED",
  "provider": "inbox",
  "idempotencyKey": "crm-deal-assigned-0001",
  "error": null,
  "replayed": false,
  "createdAt": "2026-12-12T15:20:00.000Z",
  "updatedAt": "2026-12-12T15:20:00.040Z"
}
```

### 16. POST /api/content/v1/internal/notifications/broadcast

- **Headers:** `X-Api-Key`, `Idempotency-Key` (req.).
- **Body:** el mismo que el broadcast de administración (sección 14), **sin** la sesión. Exactamente uno de `userIds` o `permission`.
- **Respuesta:** `201` (nuevo) o `200` (replay), con `recipients`.
- **Idempotencia:** igual que en el de administración, pero aquí la clave es **obligatoria**. `recipients` es la cantidad resuelta al entregar.

```bash
curl -s -X POST "$CONTENT/internal/notifications/broadcast" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: crm-maint-2026-12-12' -H 'Content-Type: application/json' \
  -d '{"title":"Mantenimiento","body":"Ventana el sábado.","permission":"crm:contacts.read"}'
```

```json
{
  "id": "0195d300-0000-7000-8000-000000000004",
  "channel": "inbox",
  "status": "ACCEPTED",
  "provider": "inbox",
  "idempotencyKey": "crm-maint-2026-12-12",
  "error": null,
  "replayed": false,
  "createdAt": "2026-12-12T15:25:00.000Z",
  "updatedAt": "2026-12-12T15:25:00.030Z",
  "recipients": 14
}
```

---

## Notificaciones del usuario

Las notificaciones `inbox` se guardan por usuario. `GET` de la lista o del contador **marca presencia** (`knownUser`): así se resuelven los broadcasts por permiso, que sólo alcanzan a usuarios que content ya vio.

### 17. GET /api/content/v1/notifications/me

- **Auth:** sesión (`SessionGuard`, `CsrfGuard`; los `GET` no exigen CSRF). Sin permiso.
- **Query:** `cursor` (≤ 512), `limit` (1–100, por defecto 20), `unread` (`true` \| `false`).
- **Respuesta:** `200 NotificationPage` = `{ items, nextCursor }`. `Notification`: `id`, `title`, `body`, `category`, `severity`, `link`, `data`, `readAt`, `createdAt`.

```bash
curl -s "$CONTENT/notifications/me?unread=true&limit=10" -H "$H_COOKIE"
```

```json
{
  "items": [
    {
      "id": "0195d400-0000-7000-8000-000000000001",
      "title": "Se te asignó un deal",
      "body": "Piloto Globex",
      "category": "crm",
      "severity": "info",
      "link": "/deals/0195c400-0000-7000-8000-000000000010",
      "data": null,
      "readAt": null,
      "createdAt": "2026-12-12T15:20:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### 18. GET /api/content/v1/notifications/me/unread-count

- **Auth:** sesión. **Respuesta:** `200 { "count": number }`.

```bash
curl -s "$CONTENT/notifications/me/unread-count" -H "$H_COOKIE"
```

```json
{ "count": 3 }
```

### 19. GET /api/content/v1/notifications/me/stream (SSE)

- **Auth:** sesión. Sin rate limit. Requiere cookie (los navegadores envían la cookie en `EventSource` del mismo origen).
- **Respuesta:** `200 text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`. Se envía `retry: 5000`.
- **Eventos:**

| Evento                 | `data` (JSON)        | Cuándo                                    |
| ---------------------- | -------------------- | ----------------------------------------- |
| `unread-count`         | `{ "count": n }`     | Al conectar, y cuando cambia el contador. |
| `notification.created` | `Notification`       | Llega una notificación nueva.             |
| `notification.read`    | `{ "id": "<uuid>" }` | Se marca como leída.                      |

- **Heartbeat:** comentario `: ping` cada 25 s.
- **Cierre:** el stream se cierra al vencer la sesión; el cliente debe re-autenticar y reconectar.
- **Límite:** `SSE_MAX_CONNECTIONS_PER_USER` (5 por defecto). Por encima: **429** `Demasiadas conexiones de stream abiertas`.
- **Multi-réplica:** los eventos se publican por Redis pub/sub (`REDIS_URL`) para que cada réplica los entregue a sus conexiones.

```bash
curl -N "$CONTENT/notifications/me/stream" -H "$H_COOKIE"
```

```text
retry: 5000

event: unread-count
data: {"count":3}

event: notification.created
data: {"id":"0195d400-0000-7000-8000-000000000002","title":"Mantenimiento","body":"Ventana el sábado.","category":"general","severity":"warning","link":null,"data":null,"readAt":null,"createdAt":"2026-12-12T15:25:00.000Z"}

: ping
```

### 20. POST /api/content/v1/notifications/me/read-all

- **Auth:** sesión. **CSRF:** sí. **Respuesta:** `204`. Marca todas como leídas y emite `unread-count`.

```bash
curl -i -X POST "$CONTENT/notifications/me/read-all" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

### 21. POST /api/content/v1/notifications/me/:id/read

- **Auth:** sesión. **CSRF:** sí. **Path:** `id` UUID. **Respuesta:** `204`. Sólo afecta a notificaciones del propio usuario.

```bash
curl -i -X POST "$CONTENT/notifications/me/0195d400-0000-7000-8000-000000000001/read" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

### 22. DELETE /api/content/v1/notifications/me/:id

- **Auth:** sesión. **CSRF:** sí. **Respuesta:** `204`. Sólo las propias.

```bash
curl -i -X DELETE "$CONTENT/notifications/me/0195d400-0000-7000-8000-000000000001" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

---

## Push

Canales de push: `webpush` (navegador, con claves VAPID) y `fcm` (móvil, con credenciales de Firebase). Cada usuario puede registrar varias suscripciones; `(userId, target)` es único.

### 23. GET /api/content/v1/push/vapid-public-key

- **Auth:** sesión. **Respuesta:** `200 { "key": string | null }`. `null` si `webpush` no está configurado.

```bash
curl -s "$CONTENT/push/vapid-public-key" -H "$H_COOKIE"
```

```json
{ "key": "<CLAVE_PUBLICA_VAPID>" }
```

### 24. POST /api/content/v1/push/subscriptions

- **Auth:** sesión. **CSRF:** sí. **Respuesta:** `201 { id, kind }`.
- **Body** (`.strict()`):

| Campo          | Tipo               | Req.                    | Validación                                                                          |
| -------------- | ------------------ | ----------------------- | ----------------------------------------------------------------------------------- |
| `kind`         | `webpush` \| `fcm` | sí                      | —                                                                                   |
| `token`        | string             | condicional (`fcm`)     | 10–4096.                                                                            |
| `subscription` | objeto             | condicional (`webpush`) | `endpoint` (≤ 2048, **https público**), `expirationTime?`, `keys?` (valores ≤ 512). |

- **Anti-SSRF:** el endpoint de `webpush` debe ser `https`, con nombre DNS público (sin IP literal, sin `localhost`, sin sufijos `.local`, `.internal`, `.lan`, `.home`, `.corp`, sin credenciales en la URL). Si no: **400** `endpoint inválido (https público)`.

```bash
curl -s -X POST "$CONTENT/push/subscriptions" -H "$H_COOKIE" -H "$H_CSRF" -H 'Content-Type: application/json' \
  -d '{"kind":"webpush","subscription":{"endpoint":"https://push.example.test/send/abc123","keys":{"p256dh":"<P256DH_DEL_NAVEGADOR>","auth":"<AUTH_DEL_NAVEGADOR>"}}}'
```

```json
{ "id": "0195d500-0000-7000-8000-000000000001", "kind": "webpush" }
```

### 25. DELETE /api/content/v1/push/subscriptions/:id

- **Auth:** sesión. **CSRF:** sí. **Respuesta:** `204`. **404** `Suscripción no encontrada` si no es del usuario o no existe.

```bash
curl -i -X DELETE "$CONTENT/push/subscriptions/0195d500-0000-7000-8000-000000000001" -H "$H_COOKIE" -H "$H_CSRF"
```

```http
HTTP/1.1 204 No Content
```

---

## Health

### 26. GET /api/content/v1/health

- **Auth:** pública. Liveness.

```bash
curl -s "$CONTENT/health"
```

```json
{ "status": "ok", "info": {}, "error": {}, "details": {} }
```

### 27. GET /api/content/v1/health/ready

- **Auth:** pública. Readiness: Postgres, Redis (si hay `REDIS_URL` o cliente inyectado) y, si `HEALTH_SMTP_VERIFY=true`, la verificación SMTP (`email:<proveedor>`). `503` si alguno falla.

```bash
curl -s "$CONTENT/health/ready"
```

```json
{
  "status": "ok",
  "info": { "postgres": { "status": "up" }, "redis": { "status": "up" } },
  "error": {},
  "details": { "postgres": { "status": "up" }, "redis": { "status": "up" } }
}
```

---

## Códigos de error por tipo

| Código | Cuándo                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 400    | Validación Zod, UUID inválido, cabecera `X-User-Reference` inválida, cursor inválido, `channel` de query inválido.                                     |
| 401    | Sin sesión, o `X-Api-Key` ausente o inválida.                                                                                                          |
| 403    | `Token CSRF inválido` o `Permisos insuficientes`.                                                                                                      |
| 404    | Plantilla, layout, mensaje, suscripción o notificación inexistente (en `GET` y mutaciones por id).                                                     |
| 409    | Idempotency-Key reutilizada con un contenido distinto.                                                                                                 |
| 422    | Plantilla inexistente o sin versión activa (también en previews), render fallido, `contentPolicy: AUDIT` sin claves de cifrado, o un destino inválido. |
| 429    | Rate limit, o demasiadas conexiones SSE del mismo usuario.                                                                                             |
