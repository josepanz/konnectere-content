# Arquitectura

- Konnectere es un polyrepo: cada repo es independiente y se integra por paquetes npm versionados.
- Un MFE exporta un manifest `KonnectereModule` (paquete `@konnectere/contracts`). El shell lo importa en build-time;
  el modo Module Federation es opcional y usa el mismo contrato (`./module` con default export `KonnectereModule`).
- Cada MFE tiene su propio BFF NestJS. No existe BFF del shell.
- Rutas de API: `/api/<modulo>/v1/...`. Errores en `application/problem+json` (RFC 9457). Correlación con `X-Request-Id`.
- Auth: OIDC; la sesión vive en Redis tras la cookie httpOnly `knx_sid`. El token nunca llega al browser.
  CSRF double-submit: cookie `knx_csrf` + header `X-CSRF-Token` en métodos no seguros.
- Permisos con formato `<modulo>:<recurso>.<accion>` (claims del IdP y/o base de datos, ver ADR 0005); `platform:admin` es superpermiso.
- Dependencias entre capas: UI (`@konnectere/ui`) <- MFE <- shell. Un MFE nunca importa de otro MFE.
- Toda respuesta lleva `X-Service-Version` (versión del `package.json`): se agrega con `serviceVersionMiddleware`
  de `@konnectere/bff-kit` en `configureApp`. No reimplementar a mano.

## Reglas de dominio: content

- Puerto 3004, prefijo `/api/content/v1`. Es a la vez BFF del centro de notificaciones del shell (sesión `knx_sid` + CSRF, SSE) y API M2M interna (`X-Api-Key` + `Idempotency-Key`) para enviar email, SMS, push o notificaciones.
- Todo envío pasa por `MessageService`: idempotencia + ledger auditable. Las plantillas (y layouts) se renderizan con `{{clave}}` escapado; no se construye HTML a mano con datos del usuario.
- Los canales salen por `ChannelRegistry` (cadena de providers con fallback): email `smtp|log`, sms `http|log`, push `webpush|fcm|log`.
- FCM es opcional: `firebase-admin` es una `optionalDependency` que la imagen por defecto no trae; configurar con `FCM_CREDENTIALS_JSON` o `FCM_CREDENTIALS_FILE` y usar la imagen con FCM.
- `reference` (de `X-User-Reference`) identifica al destinatario externo; `GET /admin/messages?reference=` filtra por él (con índice).
- Preview de plantillas: `POST /admin/templates/:key/preview` (persistida) y `POST /admin/templates/preview` (borrador, no persiste); exigen `content:templates.read`.
- El tiempo real usa `StreamHub` (SSE) sobre pub/sub de Redis; la purga programada (`PurgeService`) corre con advisory lock.
