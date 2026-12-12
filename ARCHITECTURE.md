# Arquitectura de konnectere-content

## Responsabilidad

Enviar comunicaciones (email, SMS, push) por providers intercambiables y alojar el centro de notificaciones de cada
usuario. No conoce reglas de negocio de ningún módulo: recibe "enviá esto a aquellos" y deja constancia.

## Componentes

```mermaid
flowchart LR
  subgraph HTTP
    Int[InternalController<br/>ServiceAuthGuard] --> MS
    Adm[Admin controllers<br/>Session + Permissions + CSRF] --> MS
    Adm --> Repo
    Me[MeNotificationsController<br/>PushController<br/>Session + CSRF] --> NS
    Me --> Hub
    H[HealthController]
  end
  MS[MessageService] --> TS[TemplateService]
  MS --> CR[ChannelRegistry]
  MS --> NS[NotificationService]
  MS --> CC[ContentCipher<br/>AES-256-GCM]
  CR --> EP[EmailProvider[]]
  CR --> SP[SmsProvider[]]
  CR --> PP[PushProvider[]]
  NS --> Hub[StreamHub]
  Hub --> PS{{PubSub}}
  PS --> RP[RedisPubSub]
  PS --> LP[LocalPubSub]
  TS --> Repo[(ContentRepository)]
  MS --> Repo
  NS --> Repo
  PU[PurgeService<br/>cron + advisory lock] --> Repo
  Repo --> PG[(Postgres)]
```

- **Controllers**: validan con zod y delegan; no contienen lógica de negocio.
- **MessageService**: núcleo. Idempotencia por `(callerId, Idempotency-Key)`, render, ledger, despacho por canal y cifrado AUDIT.
- **TemplateService**: resolución por `key+canal+locale` (con fallback de locale), layout por marca y render escapado
  por contexto (`src/common/render.ts`). Siembra las plantillas por defecto.
- **ChannelRegistry**: arma las cadenas de providers desde la configuración; `deliverWithFallback` y `deliverPush` implementan la
  política de fallback. El catálogo (`catalog.ts`) es el único lugar donde se conocen los providers concretos.
- **NotificationService + StreamHub**: persisten y emiten. `PubSub` es un puerto: Redis (fan-out entre réplicas) o memoria.
- **ContentRepository**: puerto de persistencia. `PrismaContentRepository` en runtime, `MemoryContentRepository` en tests
  (el Prisma real se valida con el test de integración y el smoke).
- **PurgeService**: cron configurable; el trabajo corre dentro de `pg_try_advisory_xact_lock` para que sólo una réplica purgue.

## Decisiones

| Decisión                                                                        | Motivo                                                                                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Un servicio con dos caras (BFF del shell + API M2M)                             | El canal `inbox` de un mensaje M2M es una notificación de usuario; comparten modelo y fan-out                |
| SSE y no WebSocket                                                              | Flujo unidireccional; usa la cookie de sesión tal cual, reconecta solo y pasa por el ingress sin upgrade     |
| Idempotencia por `callerId` (de la API key), no por `X-Source-Service`          | Una cabecera no autenticada no puede acceder al espacio de claves de otro servicio                           |
| `UNAVAILABLE` se reintenta con la misma clave; `ACCEPTED`/`REJECTED` son firmes | Un fallo transitorio no debe quedar "pegado"; un envío aceptado nunca se duplica                             |
| Validar (plantilla, render) **antes** de crear el registro del ledger           | Un error de plantilla (422) no deja basura ni consume la clave                                               |
| Destinatario enmascarado; contenido sólo cifrado y sólo con AUDIT               | Minimiza datos personales en la base                                                                         |
| `AAD = keyId` en AES-GCM                                                        | Un payload no puede descifrarse presentándolo con otro `keyId`                                               |
| Broadcast = mensaje `inbox` por la misma tubería                                | Hereda ledger, idempotencia y auditoría sin código aparte                                                    |
| `known_user` (usuarios vistos) para "broadcast por permiso"                     | El servicio no tiene directorio de usuarios; sólo alcanza a quienes ya usaron el centro de notificaciones    |
| Sin transacción de outbox                                                       | El mensaje se registra antes de enviar; si el proceso muere en el medio queda `PENDING` y se ve en el ledger |

## Modelo de datos

`template` (versionada por key+canal+locale) · `layout` (marca) · `message` (ledger; única `(callerId, idempotencyKey)`) ·
`notification` (por usuario, índice `(userId, createdAt desc, id)` para el cursor) · `push_subscription` (única
`(userId, target)`) · `known_user`. Ids `uuidv7()` nativos de Postgres 18.

## Límites conocidos

- El rate limit es en memoria por IP; para límites globales usar el ingress.
- Con `jwt` y sin Redis el SSE es local por instancia (ver README).
- Las notificaciones leídas se purgan a los `NOTIFICATION_READ_RETENTION_DAYS`; las no leídas no vencen.
