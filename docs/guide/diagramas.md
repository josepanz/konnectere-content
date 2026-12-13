# Diagramas de konnectere-content

Mermaid. Reflejan `src/messages` (ledger, idempotencia y despacho), `src/notifications` (inbox, SSE y push), `src/channels` (proveedores), `src/purge` y `prisma/schema.prisma`.

## 1. Flujo de mensajes y broadcast: del productor al destinatario

```mermaid
sequenceDiagram
    autonumber
    participant P as Productor (CRM, auth, ...)
    participant CT as content-bff
    participant DB as Postgres (message, notification, known_user)
    participant HUB as StreamHub (Redis pub/sub)
    participant U as Usuario (shell, SSE)

    P->>CT: POST /api/content/v1/internal/messages<br/>X-Api-Key + Idempotency-Key + channel inbox
    CT->>CT: ServiceAuthGuard y validación Zod
    CT->>DB: findMessage(callerId, Idempotency-Key)
    alt ya existe y mismo contenido
        CT-->>P: 200 replayed: true (resultado guardado)
    else ya existe y contenido distinto
        CT-->>P: 409
    else nuevo
        CT->>DB: INSERT message (status PENDING)
        CT->>CT: Resuelve destinatarios: userIds o known_user con el permiso
        CT->>DB: INSERT notification (uno por usuario, messageId)
        CT->>DB: UPDATE message status ACCEPTED
        CT->>HUB: publish notification.created (por usuario)
        CT-->>P: 201 MessageResult (ACCEPTED)
    end

    HUB-->>CT: Evento recibido en todas las réplicas
    CT-->>U: SSE event: notification.created (+ unread-count)
    U->>CT: GET /notifications/me (lista) y POST .../read
    CT->>HUB: publish notification.read / unread-count
```

## 2. Ciclo de vida de un mensaje (estados y reintentos)

```mermaid
stateDiagram-v2
    [*] --> PENDING: INSERT (idempotencia por callerId + key)
    PENDING --> ACCEPTED: proveedor aceptó (o inbox creado)
    PENDING --> REJECTED: rechazo de contrato o sin destinatarios
    PENDING --> UNAVAILABLE: fallo transitorio o excepción
    UNAVAILABLE --> ACCEPTED: repetir la misma Idempotency-Key (se reintenta)
    UNAVAILABLE --> REJECTED: repetir la misma Idempotency-Key
    PENDING --> ACCEPTED: replay de un PENDING viejo (proceso caído)
    note right of PENDING
        Si el proceso cae entre el INSERT y el UPDATE,
        el mensaje queda PENDING; repetir la clave pasado MESSAGE_PENDING_RETRY_SECONDS lo reintenta.
    end note
    ACCEPTED --> [*]
    REJECTED --> [*]
```

## 3. Despacho por canal con fallback

```mermaid
sequenceDiagram
    autonumber
    participant CT as content (MessageService)
    participant R as ChannelRegistry
    participant E1 as Proveedor 1 (p. ej. smtp)
    participant E2 as Proveedor 2 (p. ej. log)

    CT->>R: deliverWithFallback(email)
    R->>E1: send(to, subject, html, text)
    alt aceptado
        E1-->>R: accepted
    else rechazado (contrato)
        E1-->>R: rejected
        Note over R: Un rechazo corta la cadena: no hay fallback
    else no disponible (red, 5xx)
        E1-->>R: unavailable
        R->>E2: send(...)
        E2-->>R: accepted (log = accepted sin enviar nada)
        Note over R: Si toda la cadena está no disponible, resultado UNAVAILABLE
    end
    R-->>CT: { outcome, provider, reason }
    CT->>CT: fromResult → ACCEPTED | REJECTED | UNAVAILABLE
```

> El proveedor `log` responde `accepted` **sin enviar nada**. Con `log` como único proveedor, los mensajes quedan `ACCEPTED`. Ver `troubleshooting.md`.

## 4. Stream SSE de notificaciones

```mermaid
sequenceDiagram
    autonumber
    participant U as Shell (EventSource)
    participant CT as content-bff /notifications/me/stream
    participant HUB as StreamHub
    participant R as Redis pub/sub
    participant DB as Postgres

    U->>CT: GET /notifications/me/stream (cookie knx_sid)
    CT->>CT: SessionGuard y límite SSE_MAX_CONNECTIONS_PER_USER
    alt demasiadas conexiones
        CT-->>U: 429
    else ok
        CT->>HUB: listen(userId)
        CT-->>U: 200 text/event-stream + retry: 5000
        CT->>DB: unreadCount(userId)
        CT-->>U: event unread-count
        loop cada 25 s
            CT-->>U: : ping
        end
        Note over CT,R: Otra réplica publica notification.created
        R-->>HUB: envelope (todas las réplicas lo reciben)
        HUB-->>U: event notification.created
        Note over CT,U: Al vencer la sesión: res.end() y el cliente reconecta tras re-autenticar
    end
```

## 5. Modelo de datos (Prisma)

```mermaid
erDiagram
    LAYOUT {
        uuid id PK
        string brandId UK
        string name
        string headerHtml
        string footerHtml
        string primaryColor
        string backgroundColor
        string textColor
    }
    TEMPLATE {
        uuid id PK
        string key
        enum channel "email | sms | push | inbox"
        string locale
        string subject "nullable"
        string bodyHtml "nullable"
        string bodyText
        int version
        bool active
    }
    MESSAGE {
        uuid id PK
        enum channel
        string provider
        enum status "PENDING | ACCEPTED | REJECTED | UNAVAILABLE"
        string callerId
        string idempotencyKey
        string sourceService
        string userReference
        string recipient "enmascarado"
        string templateKey
        string contentHash
        enum contentPolicy "NONE | AUDIT"
        string contentEnc "cifrado, sólo AUDIT"
        string contentKeyId
        timestamptz contentExpiresAt
        string error
    }
    NOTIFICATION {
        uuid id PK
        string userId
        string title
        string body
        string category
        enum severity
        string link
        json data
        uuid messageId "lógico, sin FK"
        timestamptz readAt
    }
    PUSH_SUBSCRIPTION {
        uuid id PK
        string userId
        enum kind "webpush | fcm"
        string target "endpoint o token"
        json subscription
    }
    KNOWN_USER {
        string userId PK
        string permissions "lista"
        timestamptz lastSeenAt
    }
    TEMPLATE ||--o{ MESSAGE : "key (lógico, templateKey)"
    MESSAGE ||--o{ NOTIFICATION : "messageId (lógico)"
    KNOWN_USER ||--o{ NOTIFICATION : "userId (lógico)"
    KNOWN_USER ||--o{ PUSH_SUBSCRIPTION : "userId (lógico)"
```

Las relaciones son **lógicas** (sin FK): el ledger `message` debe poder sobrevivir a una plantilla borrada, y las notificaciones a un mensaje purgado. `known_user` guarda los permisos vistos en la última sesión; es la base de los broadcasts por permiso.

---

## 6. Ciclo de vida de un broadcast

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED: POST /admin/broadcasts
    SCHEDULED --> SENDING: publishAt vencido (job o alta inmediata) - reclamo atómico
    SENDING --> SENT: notificaciones creadas (idempotente por usuario)
    SENDING --> FAILED: resolver caído o RECIPIENT_MAX
    SENDING --> SCHEDULED: sin avance en BROADCAST_STUCK_MINUTES
    FAILED --> SCHEDULED: PUT (edición con If-Match)
    SCHEDULED --> SCHEDULED: PUT / desactivar (no se envía inactivo)
    SENT --> SENT: PUT expireAt, activar/desactivar (oculta o muestra)
    SCHEDULED --> [*]: DELETE (baja lógica)
    SENT --> [*]: DELETE (se oculta del inbox)
```

## 7. Segmentación: del destino a los usuarios

```mermaid
flowchart LR
    A[target + permission] --> B{RECIPIENT_RESOLVER}
    B -- claims --> C[(known_user<br/>tenantId, groupId, unitId)]
    B -- http --> D[Directorio externo<br/>POST type + selectors]
    C --> E[ids de usuario]
    D --> E
    P[(known_user.permissions)] -. intersección si hay permission .-> E
    E --> F{{más de RECIPIENT_MAX?}}
    F -- sí --> X[FAILED]
    F -- no --> G[createBroadcastNotifications<br/>skipDuplicates por broadcast+usuario]
    G --> H[SSE notification.created + unread-count]
    CSV[CSV text/csv<br/>validateCsv] -. selectores .-> A
```

## 8. Publicación diferida entre réplicas

```mermaid
sequenceDiagram
    participant R1 as Réplica 1 (cron)
    participant R2 as Réplica 2 (cron)
    participant DB as Postgres
    R1->>DB: pg_try_advisory_xact_lock(7340113)
    R2->>DB: pg_try_advisory_xact_lock(7340113)
    DB-->>R1: true
    DB-->>R2: false (no hace nada)
    R1->>DB: requeue SENDING colgados
    R1->>DB: ids SCHEDULED, activos, publishAt <= now
    loop cada broadcast
        R1->>DB: UPDATE status=SENDING WHERE status=SCHEDULED (reclamo)
        R1->>DB: INSERT notification (broadcastId,userId) ON CONFLICT DO NOTHING
        R1->>DB: message ACCEPTED + broadcast SENT
    end
```

## 9. Imagen adjunta por URL prefirmada

```mermaid
sequenceDiagram
    participant UI as content-web
    participant C as content
    participant S as Storage S3/MinIO
    participant U as Inbox del usuario
    UI->>C: POST /admin/images/upload-url {contentType, size}
    C-->>UI: key + uploadUrl firmada (tipo y tamaño atados)
    UI->>S: PUT uploadUrl (cuerpo = imagen)
    UI->>C: POST /admin/broadcasts {imageKey}
    C->>S: HEAD key (existe, tipo, tamaño)
    U->>C: GET /notifications/me
    C-->>U: imageUrl firmada (corta duración)
    U->>S: GET imageUrl
```

## 10. Anuncios al login

```mermaid
sequenceDiagram
    participant Sh as Shell (LoginAnnouncements)
    participant C as content
    participant DB as Postgres
    Sh->>C: GET /notifications/me/announcements/pending
    C->>DB: vigentes + atributos del usuario + vistas de hoy
    C-->>Sh: items por prioridad (shownToday < dailyCap)
    Sh->>Sh: muestra el popup de mayor prioridad
    Sh->>C: POST /notifications/me/announcements/:id/shown
    C->>DB: count+1 (WHERE count < dailyCap)
    C-->>Sh: {shownToday, remaining, capped}
```

## 11. Evento de sistema y preferencias

```mermaid
flowchart TD
    P[BFF productor] -->|POST /internal/notify-user/event<br/>Idempotency-Key| E{evento activo?}
    E -- no --> N[404]
    E -- sí --> L[para cada canal por defecto]
    L --> M{mandatory?}
    M -- no --> Q{preferencia desactivada?}
    Q -- sí --> S[skipped: preference_disabled]
    Q -- no --> K
    M -- sí --> K{hay contacto?}
    K -- no --> S2[skipped: no_contact]
    K -- sí --> T[plantilla del canal -> MessageService.send<br/>clave clave:canal]
    T --> R[sent / failed por canal]
```

## 12. Dispositivo nuevo

```mermaid
sequenceDiagram
    participant A as BFF de login (p. ej. auth-bff)
    participant C as content
    participant DB as Postgres
    A->>C: POST /internal/security/device-seen {userId, fingerprint, contact}
    C->>C: hash = HMAC(pepper, fingerprint)
    C->>DB: touchDevice (tope y retención)
    alt huella nueva y el usuario ya tenía otras
        C->>C: notifyUser(security.new-device) idempotente
        C-->>A: {newDevice: true, alerted: true}
    else conocida o primer dispositivo
        C-->>A: {newDevice, alerted: false}
    end
```

## 13. Modelo de datos agregado

```mermaid
erDiagram
    BROADCAST {
        uuid id PK
        string targetType "ALL TENANT GROUP UNIT USER"
        json selectors
        string permission
        timestamptz publishAt
        timestamptz expireAt
        enum status "SCHEDULED SENDING SENT FAILED"
        boolean active
        int version
        string createdBy
        string updatedBy
        timestamptz deletedAt
    }
    ANNOUNCEMENT {
        uuid id PK
        int priority
        int dailyCap
        boolean active
        int version
    }
    ANNOUNCEMENT_VIEW {
        uuid announcementId
        string userId
        string day
        int count
    }
    EVENT_DEFINITION {
        string key UK
        boolean mandatory
        enum defaultChannels
        json templates
    }
    NOTIFICATION_PREFERENCE {
        string userId
        string eventKey
        enum channel
        boolean enabled
    }
    KNOWN_DEVICE {
        string userId
        string fingerprintHash
        timestamptz lastSeenAt
    }
    NOTIFICATION {
        uuid broadcastId "único con userId"
        boolean hidden
        timestamptz expireAt
    }
    BROADCAST ||--o{ NOTIFICATION : "broadcastId (lógico)"
    ANNOUNCEMENT ||--o{ ANNOUNCEMENT_VIEW : "announcementId (lógico)"
    EVENT_DEFINITION ||--o{ NOTIFICATION_PREFERENCE : "eventKey (lógico)"
```
