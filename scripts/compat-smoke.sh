#!/usr/bin/env bash
# Humo de compatibilidad hacia atrás (ADR 0013): ejercita los endpoints que ya existían en la versión anterior contra la
# base migrada con el esquema nuevo. Lo invoca el job `compat-previous` de ci.yml; también sirve a mano.
#
# Variables: BASE (url con prefijo /api/content/v1), API_KEY (clave M2M en claro), SID (id de sesión ya sembrado en Redis
# para el usuario COMPAT_USER), COOKIE_PREFIX (opcional, `knx` por defecto) y ORIGIN (opcional, por defecto el origen de
# BASE). Sale distinto de 0 ante el primer fallo.
set -euo pipefail

BASE="${BASE:?BASE requerido}"
API_KEY="${API_KEY:?API_KEY requerida}"
SID="${SID:?SID requerido}"
USER_ID="${COMPAT_USER:-compat-user}"
CSRF="compat-csrf-token"
PREFIX="${COOKIE_PREFIX:-knx}"
# Con COOKIE_SECURE=true las cookies llevan `__Host-` (CSRF desde bff-kit 1.15, sesión desde 1.16) y en http o en
# versiones anteriores no: se mandan las dos variantes con el mismo valor (el BFF solo lee la de su configuración).
COOKIE="Cookie: ${PREFIX}_sid=${SID}; __Host-${PREFIX}_sid=${SID}; ${PREFIX}_csrf=${CSRF}; __Host-${PREFIX}_csrf=${CSRF}"
# Las mutaciones con sesión validan el origen (bff-kit >= 1.15): se manda el del host llamado, como un navegador.
ORIGIN="${ORIGIN:-$(printf '%s' "$BASE" | sed -E 's#^(https?://[^/]+).*#\1#')}"

fail() { echo "FALLO: $*" >&2; exit 1; }

# status_of <esperado> <descripcion> <curl args...>: verifica el código HTTP y deja el cuerpo en $BODY.
status_of() {
  local expected="$1" label="$2"; shift 2
  local out code
  out="$(curl -sS -o /tmp/compat-body -w '%{http_code}' "$@")" || fail "$label: curl falló"
  code="$out"; BODY="$(cat /tmp/compat-body)"
  [ "$code" = "$expected" ] || fail "$label: esperaba HTTP $expected y fue $code. Cuerpo: $BODY"
  echo "ok   $label (HTTP $code)"
}

status_of 200 "GET /health" "$BASE/health"
status_of 200 "GET /health/ready (base con esquema nuevo)" "$BASE/health/ready"

# M2M: mensaje inbox (inserta en `notification` y en el ledger con el esquema nuevo).
status_of 201 "POST /internal/messages (inbox)" -X POST "$BASE/internal/messages" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: compat-msg-0001' -H 'Content-Type: application/json' \
  -d "{\"channel\":\"inbox\",\"userIds\":[\"$USER_ID\"],\"subject\":\"Compat\",\"text\":\"Hola\",\"category\":\"compat\"}"
echo "$BODY" | grep -q '"status":"ACCEPTED"' || fail "el mensaje inbox no quedó ACCEPTED: $BODY"
status_of 200 "POST /internal/messages (replay idempotente)" -X POST "$BASE/internal/messages" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: compat-msg-0001' -H 'Content-Type: application/json' \
  -d "{\"channel\":\"inbox\",\"userIds\":[\"$USER_ID\"],\"subject\":\"Compat\",\"text\":\"Hola\",\"category\":\"compat\"}"
status_of 201 "POST /internal/notifications/broadcast" -X POST "$BASE/internal/notifications/broadcast" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: compat-bcast-0001' -H 'Content-Type: application/json' \
  -d "{\"title\":\"Aviso compat\",\"body\":\"Cuerpo\",\"userIds\":[\"$USER_ID\"]}"
status_of 401 "M2M sin clave" -X POST "$BASE/internal/messages" -H 'Content-Type: application/json' -d '{}'

# Sesión: inbox del usuario, contador, lectura, ledger y plantillas.
status_of 200 "GET /notifications/me" "$BASE/notifications/me" -H "$COOKIE"
echo "$BODY" | grep -q 'Compat' || fail "el inbox no muestra el mensaje M2M: $BODY"
echo "$BODY" | grep -q 'Aviso compat' || fail "el inbox no muestra el broadcast M2M: $BODY"
status_of 200 "GET /notifications/me/unread-count" "$BASE/notifications/me/unread-count" -H "$COOKIE"
echo "$BODY" | grep -q '"count":2' || fail "contador inesperado: $BODY"
status_of 204 "POST /notifications/me/read-all" -X POST "$BASE/notifications/me/read-all" \
  -H "$COOKIE" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
status_of 200 "GET /notifications/me/unread-count (tras leer)" "$BASE/notifications/me/unread-count" -H "$COOKIE"
echo "$BODY" | grep -q '"count":0' || fail "el contador no bajó a 0: $BODY"
status_of 200 "GET /admin/messages" "$BASE/admin/messages" -H "$COOKIE"
[ "$(echo "$BODY" | grep -o '"sourceService":"compat"' | wc -l)" = 2 ] || fail "el ledger no lista los 2 mensajes: $BODY"
status_of 200 "GET /admin/templates" "$BASE/admin/templates" -H "$COOKIE"
status_of 201 "POST /admin/templates (alta)" -X POST "$BASE/admin/templates" \
  -H "$COOKIE" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d '{"key":"compat-tpl","channel":"inbox","locale":"es","subject":"S","bodyText":"Hola {{n}}"}'
echo "all compat checks passed"
