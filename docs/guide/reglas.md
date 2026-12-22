# Motor de reglas de notificación

Un productor (cualquier BFF) **emite un evento del catálogo con contexto** y content decide **a quién** avisar, **por qué canales**, **con qué texto** y **a qué pantalla** llevar, según **reglas configurables desde content-web**, sin tocar código. El productor nunca elige destinatarios: los decide la regla.

Prefijo de todas las rutas: `/api/content/v1`. Autenticación: M2M con `X-Api-Key` en `/internal/*`; sesión (`knx_sid`) más `Origin` permitido y `X-CSRF-Token` en las escrituras de `/admin/*` (ver [configuracion.md](./configuracion.md#cookies-y-csrf-iguales-a-konnectere-auth-bff)).

## 1. Conceptos

| Concepto          | Qué es                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evento (catálogo) | `EventDefinition`: clave (`crm.deal.assigned`), `source` (servicio dueño), `contextSchema`, canales por defecto, `mandatory`, plantillas.         |
| Regla             | `NotificationRule`: condiciones, destinatarios, canales, contenido, acción y throttle para un evento. Varias reglas por evento (tope 50).         |
| Emisión           | `EventEmission`: ledger de cada `emit` (qué reglas se evaluaron, a cuántos llegó, por canal, errores). Retención configurable (90 días).          |
| `source`          | Id del servicio M2M que emite (o su alias, ver `EVENT_SOURCE_ALIASES`). Un servicio sólo puede emitir y declarar eventos con prefijo `<source>.`. |

Flujo de `emit`: valida contexto -> busca el evento (404/403) -> registra la emisión (idempotente) -> evalúa reglas activas por prioridad -> resuelve destinatarios (unión + exclusiones) -> aplica throttle y preferencias -> renderiza -> envía por inbox/push (un mensaje por tanda) y email/sms (uno por destinatario con contacto) -> cierra la emisión.

Estados de la emisión: `QUEUED` y `PROCESSING` (transitorios), `PROCESSED`, `PARTIAL` (hubo envíos y fallos), `FAILED` (sólo fallos o error de regla), `NO_RULES` (no hay reglas activas **o ninguna coincidió**; el detalle muestra por qué).

## 2. Destinatarios (`recipients`, hasta 20 bloques, resultado = unión)

```json
[
  { "type": "users", "userIds": ["u1", "u2"] },
  { "type": "permission", "permissions": ["crm:deals.write"] },
  { "type": "context", "path": "owner.id" },
  { "type": "context", "path": "watcherIds[]" },
  {
    "type": "target",
    "target": { "type": "UNIT", "selectors": [{ "tenant": "{{tenantId}}", "unit": "{{unitId}}" }] },
    "permission": "crm:deals.read"
  }
]
```

- `users`: personas fijas (1..500). Se aceptan ids no vistos todavía (el inbox se crea igual).
- `permission`: todos los usuarios conocidos con alguno de los permisos (OR). Incluye `platform:admin`, igual que los broadcasts.
- `context`: ids que vienen en el evento (escalar o lista). Si el evento tiene `contextSchema`, la ruta debe existir en él (422 si no). El sufijo `[]` es opcional y marca una lista.
- `target`: jerarquía `ALL|TENANT|GROUP|UNIT|USER` con el `RecipientResolver` configurado (`claims` o `http`). Los selectores aceptan `{{variables}}`; si una variable falta, ese selector se descarta con advertencia `target_selector_dropped:*`.
- `excludeActor` (por defecto `true`) quita al `actor.id` del evento; `excludeUserIds` quita una lista fija. Las exclusiones se aplican a todos los bloques.
- Resultado determinístico, sin repetidos, acotado por `RECIPIENT_MAX` (si se pasa, la regla falla con `error` y la emisión queda `FAILED`/`PARTIAL`).
- Un id de contexto inválido (vacío, >128 caracteres, con control o no escalar) se ignora con advertencia `context_path_invalid:*`; ruta ausente: `context_path_missing:*`; más de 1000 ids por ruta: se trunca.

## 3. Condiciones (`conditions`, opcional)

Árbol `{ "all": [...] } | { "any": [...] } | { "not": {...} } | { "path", "op", "value" }`. Profundidad máxima 5, hasta 50 nodos. Operadores:

| `op`                     | Significado                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `eq`, `neq`              | Igualdad estricta (sin mezclar tipos). `neq` con ruta ausente es verdadero.             |
| `in`, `nin`              | Valor en lista (1..100 escalares). Si el dato es una lista, basta una intersección.     |
| `exists`                 | Presente y no nulo. `value: false` invierte.                                            |
| `gt`, `gte`, `lt`, `lte` | Números (también numéricos en texto), fechas ISO o texto. Tipos incomparables => falso. |
| `contains`               | Subtexto (sensible a mayúsculas) o elemento de lista.                                   |
| `changed`                | Mira `context.changes[path] = {before, after}`; `value` opcional `{from?, to?}`.        |

Sin código arbitrario ni regex. Una regla sin condiciones siempre coincide.

## 4. Contenido, variables y acción

- Prioridad de contenido por canal: `templateOverrides[canal]` de la regla > plantilla por canal del evento > `content` inline de la regla. Sin ninguno, el canal se omite (`no_content`).
- `content`: `{ "subject": "Deal {{deal.name}}", "text": "Te asignaron {{deal.name}}" }`. Si falta `subject` se usa el nombre del evento.
- Variables `{{ruta}}` sobre el contexto, más `{{event.key}}`, `{{event.name}}`, `{{resource.type}}`, `{{resource.id}}`, `{{actor.id}}`, `{{actor.display}}` (las reservadas pisan al contexto). Sólo sustitución, sin lógica. Una lista de escalares se une con coma.
- Escape según canal: HTML en el cuerpo de email (los valores se escapan, los saltos de línea pasan a `<br>`; el texto literal de la regla se interpreta como HTML), una línea en asunto/título, texto plano en inbox/push/sms, **url-encoding** en URLs.
- Faltante => vacío + advertencia (`missing:<ruta>`) en la emisión; **nunca** error de entrega. Con plantillas del servicio (`templateOverrides`) rige el render estricto de plantillas: un valor faltante hace fallar ese canal.
- `action`: `{ "label": "Ver deal", "urlTemplate": "/crm/deals/{{resource.id}}", "link": "/crm/deals/{{resource.id}}" }`. `label` y `urlTemplate` van juntos. Se valida al guardar (con las variables reemplazadas por `x`) y otra vez al renderizar contra `ACTION_URL_ALLOWED_HOSTS` (ruta relativa o https a host permitido); si el resultado no es válido se descarta con `action_url_dropped`. En inbox va como botón; en push, como `link`. Poné en las variables sólo trozos de ruta (no URLs completas).
- Contactos para email/sms: `context.contacts.<userId> = {email, phone}` o, con un único destinatario, `context.contact`. Sin contacto: `skipped: no_contact`. El ledger **redacta** `contact`/`contacts` y cualquier clave sensible (`token`, `password`, `secret`, `*_hash`, ...).
- Throttle `{ "windowSeconds": 3600, "key": "recipient" | "recipient+resource" }`: no repite el aviso al mismo destinatario (o destinatario + `resource.id`) dentro de la ventana; la ventana se reserva antes de enviar.
- Preferencias: un usuario que desactivó el canal para el evento no lo recibe, salvo eventos `mandatory`.

## 5. Contrato HTTP admin

Permisos nuevos: `content:rules.read` (listados, detalle, vista previa, emisiones, directorio) y `content:rules.write` (alta, edición, borrado, duplicar, alternar, prueba). Errores en `application/problem+json`: 400 cuerpo inválido, 401 sin sesión, 403 sin permiso/CSRF, 404, 409 versión, 422 regla inválida respecto del evento/configuración.

### 5.1 Forma de una regla (`RuleView`)

```json
{
  "id": "uuid",
  "eventKey": "crm.deal.assigned",
  "eventName": "Deal asignado",
  "eventSource": "crm",
  "name": "Avisar al asignado",
  "description": null,
  "active": true,
  "priority": 100,
  "conditions": null,
  "recipients": [{ "type": "context", "path": "assignee.id" }],
  "excludeActor": true,
  "excludeUserIds": [],
  "channels": null,
  "templateOverrides": null,
  "content": { "subject": "Deal {{deal.name}}", "text": "Te asignaron {{deal.name}}" },
  "action": { "label": "Ver deal", "urlTemplate": "/crm/deals/{{resource.id}}" },
  "category": null,
  "severity": null,
  "throttle": null,
  "version": 1,
  "createdBy": "admin-1",
  "updatedBy": "admin-1",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "updatedAt": "2026-12-17T10:00:00.000Z"
}
```

`channels: null` = canales por defecto del evento (para limpiar, enviar `null` o `[]`). `severity`: `info|success|warning|error|null`. `category`/`severity` nulos heredan los del evento.

### 5.2 Endpoints de reglas

| Método y ruta                             | Permiso | Cuerpo / respuesta                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/rules?eventKey&source&active` | read    | `200 { "items": RuleView[] }` (sin paginación; ordenadas por evento, prioridad).                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /admin/rules`                       | write   | Cuerpo: `eventKey`, `name`, `recipients` (obligatorios) + opcionales de `RuleView` (`description, active, priority, conditions, excludeActor, excludeUserIds, channels, templateOverrides, content, action, category, severity, throttle`). `201 RuleView`.                                                                                                                                                                                                                        |
| `GET /admin/rules/:id`                    | read    | `200 RuleView`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PATCH /admin/rules/:id`                  | write   | Parche parcial (mismos campos, sin `eventKey`); `null` limpia los opcionales. `If-Match: <version>` o `version` en el cuerpo es **opcional**: si viene y no coincide, `409`. `200 RuleView`.                                                                                                                                                                                                                                                                                       |
| `DELETE /admin/rules/:id`                 | write   | `204`. Borrado real (queda en la auditoría de datos).                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /admin/rules/:id/duplicate`         | write   | `201 RuleView` (copia **inactiva**, nombre `"<nombre> (copia)"`).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /admin/rules/:id/toggle`            | write   | Cuerpo `{}` (alterna) o `{ "active": true }`. `200 RuleView`.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /admin/rules/preview`               | read    | Ver 5.3. `200`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /admin/rules/defaults/restore`      | write   | Cuerpo opcional `{ "eventKey": "crm.deal.assigned" }` (sin él, todos los eventos que existen). Vuelve a crear, una sola vez, las reglas por defecto que faltan (borradas o nunca sembradas); no toca las existentes. `200 { "restored": [{ eventKey, seedKey, ruleId, name }] }` (vacío si no faltaba nada). `404` si el evento no tiene reglas por defecto. La regla restaurada queda con `createdBy` = el operador, así que la alta queda en la auditoría de datos con su actor. |
| `POST /admin/rules/:id/test`              | write   | Cuerpo opcional `{ context?, actor?, resource?, locale? }`. Envía **sólo al operador** por inbox con `[TEST]` en el título. `200 { messageId, status, rendered: {subject, text, actionLabel, actionUrl}, warnings[] }`. No evalúa condiciones ni throttle. `422` si la regla no tiene contenido para inbox.                                                                                                                                                                        |

### 5.3 Vista previa

`POST /admin/rules/preview` con `{ "ruleId": "uuid" }` **o** `{ "rule": { ...borrador (eventKey incluido o en el nivel superior)... } }`, más:

```json
{
  "eventKey": "crm.deal.assigned",
  "rule": {
    "name": "x",
    "recipients": [{ "type": "context", "path": "assignee.id" }],
    "content": { "text": "Hola {{deal.name}}" }
  },
  "context": { "assignee": { "id": "ana" }, "deal": { "name": "Acme" } },
  "actor": { "id": "boss", "display": "La Jefa" },
  "resource": { "type": "deal", "id": "77" },
  "locale": "es"
}
```

Si `context` viene vacío se usan los `sample` del `contextSchema` del evento. Respuesta (no envía nada, no aplica throttle ni preferencias):

```json
{
  "matched": true,
  "conditionTrace": {
    "kind": "leaf",
    "matched": true,
    "path": "deal.name",
    "op": "eq",
    "actual": "Acme",
    "expected": "Acme"
  },
  "recipients": { "count": 1, "sample": ["ana"], "bySpec": [{ "type": "context", "count": 1 }] },
  "rendered": {
    "inbox": {
      "source": "inline",
      "subject": "Deal Acme",
      "text": "Hola Acme",
      "actionLabel": "Ver deal",
      "actionUrl": "/crm/deals/77",
      "warnings": []
    }
  },
  "warnings": ["inbox:missing:falta"]
}
```

- `conditionTrace`: árbol `{kind: all|any|not|leaf, matched, children?, path?, op?, actual?, expected?}`.
- `recipients.sample` hasta 20 ids; `bySpec` = personas que aporta cada bloque (después de exclusiones; los bloques pueden solaparse).
- `rendered[canal]`: `source: inline|template|none`; con plantilla agrega `templateKey` (y `warnings` con `template_error:*` si falla); en email agrega `html`.
- `warnings` mezcla destinatarios (`context_path_missing:*`, `recipients_error:*`) y render (`<canal>:missing:<ruta>`, `<canal>:action_url_dropped`, `<canal>:no_content`).

### 5.4 Ejecuciones

- `GET /admin/emissions?eventKey&source&status&resourceType&resourceId&from&to&cursor&limit` (read) -> `200 { "items": EmissionSummary[], "nextCursor": string|null }`.
- `GET /admin/emissions/:id` (read) -> `EmissionSummary` + `context` (redactado) + `evaluation[]`.

```json
{
  "id": "uuid",
  "source": "crm",
  "eventKey": "crm.deal.assigned",
  "status": "PROCESSED",
  "actorId": "boss",
  "resourceType": "deal",
  "resourceId": "77",
  "occurredAt": "...",
  "receivedAt": "...",
  "rulesMatched": 1,
  "recipients": 1,
  "deliveries": { "inbox": { "sent": 1, "skipped": 0, "failed": 0 } },
  "error": null,
  "traceId": "req-...",
  "context": { "assignee": { "id": "ana" } },
  "evaluation": [
    {
      "ruleId": "uuid",
      "ruleName": "Avisar al asignado",
      "matched": true,
      "conditionTrace": { "kind": "all", "matched": true, "children": [] },
      "recipients": { "count": 1, "bySpec": [{ "type": "context", "count": 1 }] },
      "deliveries": { "inbox": { "sent": 1, "skipped": 0, "failed": 0 } },
      "skipReasons": { "preference_disabled": 0 },
      "warnings": [],
      "error": "solo si la regla falló"
    }
  ]
}
```

`status`: `QUEUED|PROCESSING|PROCESSED|PARTIAL|FAILED|NO_RULES`. Motivos de omisión (`skipReasons`): `preference_disabled`, `throttled`, `no_content`, `no_contact`, `invalid_contact`, `no_subscription`, `replayed_conflict`. Advertencias de entrega: `delivery_failed:<motivo>`. `cursor` inválido => 422.

### 5.5 Directorio y catálogo

- `GET /admin/known-users?q=&limit=` (read, `limit` 1..50, 20 por defecto) -> `{ "items": [{ "userId", "username", "tenantId", "groupId", "unitId", "lastSeenAt" }] }`. Busca por id o nombre de usuario (contiene, sin distinguir mayúsculas), más recientes primero. `username` es el de la última sesión (puede ser `null`).
- `GET /admin/permissions/known` (read) -> `{ "items": ["crm:deals.read", ...] }` (permisos vistos en sesiones, ordenados).
- `GET /admin/events` (y `GET /admin/events/:id`) ahora incluye por evento:

```json
{
  "key": "crm.deal.assigned",
  "source": "crm",
  "resourceType": "deal",
  "contextSchema": [{ "path": "assignee.id", "type": "id", "label": "Asignado", "sample": "ana" }],
  "rules": { "total": 3, "active": 2 },
  "...": "campos existentes"
}
```

`contextSchema[].type`: `string|number|boolean|date|id|id[]`. El alta/edición de eventos (`POST/PUT /admin/events`) acepta `contextSchema` y `resourceType`; `source` no se edita desde la consola (lo fija el productor al declarar).

## 6. API M2M

### 6.1 Emitir un evento

```bash
curl -X POST "$CONTENT/api/content/v1/internal/events/emit" \
  -H "X-Api-Key: $KEY" -H "Idempotency-Key: deal-77-assigned-v1" -H "Content-Type: application/json" \
  -d '{
    "eventKey": "crm.deal.assigned",
    "actor": { "id": "boss", "display": "La Jefa" },
    "resource": { "type": "deal", "id": "77" },
    "context": { "assignee": { "id": "ana" }, "deal": { "name": "Acme" } },
    "occurredAt": "2026-12-17T10:00:00Z",
    "locale": "es"
  }'
```

Respuesta `202`:

```json
{
  "emissionId": "uuid",
  "status": "PROCESSED",
  "rulesMatched": 1,
  "recipients": 1,
  "deliveries": { "inbox": { "sent": 1, "skipped": 0, "failed": 0 } },
  "replayed": false
}
```

- `Idempotency-Key` obligatoria (8..128: letras, números, `. _ : -`). Idempotente por `(source, clave)`: repetir devuelve el resultado guardado con `replayed: true` (sin reenviar). La misma clave con otro `eventKey` => 409.
- `context` hasta `EVENT_CONTEXT_MAX_BYTES` (32 KB; si no, 413) y 8 niveles (422). No hay campo de destinatarios: el cuerpo es estricto (400 si se manda `userIds`).
- 404 si el evento no existe o está inactivo; 403 si pertenece a otro `source` (o no tiene); 503 con `RULES_ENGINE_ENABLED=false`.
- Si los destinatarios únicos superan `EVENT_SYNC_MAX_RECIPIENTS` (500) responde `202` con `"status": "QUEUED"`: lo procesa el job (cada minuto) con reclamo condicional `QUEUED -> PROCESSING` bajo advisory lock; consultá el resultado en `GET /admin/emissions/:id`.
- Un `FAILED` también queda guardado: reintentar con la misma clave devuelve ese resultado. Para reintentar de verdad, usá otra clave.

### 6.2 Declarar los eventos del productor

```bash
curl -X PUT "$CONTENT/api/content/v1/internal/events/definitions" \
  -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{ "events": [ {
    "key": "crm.deal.assigned", "name": "Deal asignado", "description": "Se asignó un deal",
    "category": "crm", "severity": "info", "mandatory": false,
    "defaultChannels": ["inbox"], "resourceType": "deal",
    "contextSchema": [
      { "path": "assignee.id", "type": "id", "label": "Persona asignada", "sample": "u-1001" },
      { "path": "deal.name", "type": "string", "label": "Nombre del deal", "sample": "Renovación" }
    ] } ] }'
```

Respuesta `200 { "source": "crm", "results": [{ "key", "status": "created|updated|adopted|unchanged|rejected", "reason"? }] }`. 403 (y no se declara nada) si alguna clave no empieza con `<source>.`. Al re-declarar sólo se actualiza el contrato (`name`, `description`, `contextSchema`, `resourceType`): **no** se pisa lo que ajusta el operador (canales por defecto, `mandatory`, severidad, plantillas, `active`). Un evento sin `source` creado por un operador se **adopta**; uno de otro source se rechaza (`owned_by:<source>`). Declaralo al arrancar el servicio.

### 6.3 Compatibilidad

`POST /internal/notify-user/event` se mantiene sin cambios (un usuario, plantilla por canal). El camino nuevo es `emit`.

## 7. Cómo notificar una acción nueva (paso a paso)

Ejemplo: avisar al aprobador cuando se rechaza un presupuesto en `crm`.

1. **Declarar el evento** en el arranque del productor (`PUT /internal/events/definitions`) con la clave `crm.quote.rejected`, `resourceType: "quote"` y un `contextSchema` con los campos que las reglas podrán usar (`approver.id` tipo `id`, `quote.number` tipo `string`, `reason` tipo `string`, con `sample`).
2. **Emitir** donde ocurre la acción (`POST /internal/events/emit`) con `actor`, `resource` y sólo los datos del contexto; la `Idempotency-Key` debe ser estable para esa acción (por ejemplo `quote-<id>-rejected-<version>`), así un reintento no duplica el aviso.
3. **Crear la regla** en content-web (Reglas -> Nueva): evento `crm.quote.rejected`, destinatarios "Del evento" `approver.id`, canal `inbox`, texto `Presupuesto {{quote.number}} rechazado: {{reason}}`, acción "Ver presupuesto" `/crm/quotes/{{resource.id}}`.
4. **Probar**: botón de vista previa con el contexto de ejemplo y "Enviarme prueba". Revisá las advertencias.
5. **Activar** la regla y emitir un evento real; verificá en Ejecuciones (`/admin/emissions`) cuántos recibieron por canal y por qué se omitió alguno.
6. Para sumar gente o canales después (supervisores por permiso, email, throttle) se edita la regla: no hay cambios de código ni de despliegue.

Reglas por defecto: content siembra (idempotente, `SEED_DEFAULT_RULES`, desactivable con `false`) las reglas que reproducen avisos que crm ya hacía a mano. Sólo se siembran cuando **el evento existe**: al arrancar content, y cada vez que un productor **declara o adopta** el evento (`PUT /internal/events/definitions`), así que da igual quién arranque primero. Cada regla se identifica por un marcador estable (tabla `rule_seed`: `eventKey` + `seedKey`, no por el nombre), de modo que no se duplica.

| Evento                 | `seedKey`                           | Qué hace                                                                                                                                                         |
| ---------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crm.deal.assigned`    | `crm.deal.assigned:notify-assignee` | Inbox a `assignee.id`; "Se te asignó un deal" / `{{deal.name}}`; severidad `info`, categoría `crm`; acción "Ver deal" `/crm/deals/{{resource.id}}`.              |
| `crm.activity.overdue` | `crm.activity.overdue:notify-owner` | Inbox a `owner.id`; "Actividad vencida" / `{{activity.subject}}`; severidad `warning`, categoría `crm`; acción "Ver actividades" `/crm/activities?overdue=true`. |

Reglas del seed: una regla sembrada que **nadie editó** (`createdBy = system:seed` y `version = 1`) se actualiza a la definición vigente (también la sembrada por la versión anterior, que se adopta por evento + creador + nombre); si el operador la editó, no se toca. Si el operador **borra** la regla, el borrado se **respeta**: la marca queda en `rule_seed` con `deletedAt` y no se vuelve a sembrar (ni al arrancar ni al declarar). Para recuperarla hay que pedirlo: `POST /admin/rules/defaults/restore`. La siembra corre bajo advisory lock (`7340115`).

## 8. Auditoría, seguridad y operación

- `notification_rule` y `event_definition` están auditadas con `knx-audit` (alta, edición y borrado quedan en `data_audit_log` con el actor de la sesión). `event_emission` es un ledger propio con retención (no se audita por trigger).
- Las reglas sólo las editan operadores con `content:rules.write`; no hay evaluación de código ni plantillas con lógica.
- Jobs: cola de emisiones (`EVENT_QUEUE_CRON`, advisory lock `7340114`, reencola `PROCESSING` colgadas tras `BROADCAST_STUCK_MINUTES`) y purga diaria de emisiones vencidas y ventanas de throttle (misma tarea de purga, lock `7340112`).
- Migraciones aditivas `20261217120000_rules_engine` y `20261218120000_rule_seed` y `20261218130000_rule_seed_deleted` (tabla `rule_seed` con `deletedAt`, sin tocar tablas auditadas); compatibles con la versión anterior.
- Variables de entorno: ver [configuración, sección 15.8](configuracion.md#158-motor-de-reglas-de-notificación).
- Problemas frecuentes: [troubleshooting, sección J](troubleshooting.md#j-motor-de-reglas).
