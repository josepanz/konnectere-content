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
