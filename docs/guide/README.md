# Guía técnica de konnectere-content

Servicio de contenido y notificaciones del ecosistema Konnectere: plantillas y layouts por marca, envío de mensajes por
canal (email, SMS, push e inbox) con idempotencia y ledger, notificaciones in-app con tiempo real (SSE), suscripciones
push y purga de retención. Incluye broadcasts administrables y segmentados (jerarquía, CSV, programación), anuncios al login, imágenes por URL prefirmada, catálogo de eventos con preferencias, detección de dispositivo nuevo, FCM con tópicos y estado de entrega de SMS.

Base de la API: `/api/content/v1`. Puerto local: `3004`.

## Índice

| Documento                                  | Contenido                                                                                                                                                                                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [endpoints.md](./endpoints.md)             | Los 63 endpoints (27 base + 36 de mensajería avanzada, más los 3 de auditoría de datos): sesión, permisos, `Idempotency-Key`, `If-Match`, body y query, respuestas, errores y ejemplos curl.                                                   |
| [configuracion.md](./configuracion.md)     | Cada variable de entorno, proveedores por canal (SMTP, SMS HTTP, webpush, FCM), cifrado de auditoría, retención, build args y la sección 15 de mensajería avanzada (segmentación, programación, anuncios, imágenes, dispositivos, estado SMS). |
| [reglas.md](./reglas.md)                   | Motor de reglas de notificación: destinatarios, condiciones, variables, contrato HTTP admin (reglas, vista previa, ejecuciones), API M2M `emit`/`definitions` y "cómo notificar una acción nueva" paso a paso.                                 |
| [implementacion.md](./implementacion.md)   | Local (Docker y pnpm), migraciones (ADR 0013), despliegue con kustomize, integración de productores por M2M, alta de un endpoint y decisiones de diseño de la mensajería avanzada (§7).                                                        |
| [diagramas.md](./diagramas.md)             | Flujo de mensajes y broadcast, ciclo de vida de un mensaje, despacho con fallback, stream SSE, ER desde Prisma y los diagramas 6-13 (broadcast, segmentación, scheduler, imágenes, anuncios, eventos, dispositivo nuevo).                      |
| [un-solo-proceso.md](./un-solo-proceso.md) | `createApp` / `AppModule` / `loadConfig` exportados (`./app`) para alojar este BFF junto a otros en un mismo proceso (free-tier), y riesgos de convivencia.                                                                                    |
| [troubleshooting.md](./troubleshooting.md) | Errores reales de configuración, API, entrega, tiempo real, purga y plantillas, más inconsistencias detectadas.                                                                                                                                |

## Lectura rápida

- Productores: `POST /internal/messages` con `X-Api-Key` e `Idempotency-Key`. Repetir la misma clave es seguro.
- Usuarios: `GET /notifications/me`, contador y stream SSE en `GET /notifications/me/stream`.
- Backoffice: `POST /admin/broadcasts` (destino jerárquico, `publishAt`/`expireAt`, imagen), anuncios al login y catálogo de eventos; interfaz en `konnectere-content-web`.
- Otros BFFs: `POST /internal/notify-user/event` (eventos del catálogo), `POST /internal/security/device-seen` y `PUT /internal/users/attributes`.
- Motor de reglas: los productores declaran eventos (`PUT /internal/events/definitions`) y los emiten (`POST /internal/events/emit`); los operadores arman reglas en la consola. Ver [reglas.md](./reglas.md).
- **Antes de producción**: los canales por defecto son `log`, que marca los mensajes como `ACCEPTED` sin enviar nada. Ver [troubleshooting.md](./troubleshooting.md).

## Fuentes

- Código: `src/admin`, `src/messages`, `src/notifications`, `src/channels`, `src/templates`, `src/purge`, `src/config`, `prisma/schema.prisma`.
- Decisiones: `konnectere-platform/docs/adr` (0004 sesión, 0010 servicio de contenido y notificaciones, 0013 migraciones).
- Contrato resumido ya existente: [`../../README.md`](../../README.md).
