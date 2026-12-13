# Guía técnica de konnectere-content

Servicio de contenido y notificaciones del ecosistema Konnectere: plantillas y layouts por marca, envío de mensajes por
canal (email, SMS, push e inbox) con idempotencia y ledger, notificaciones in-app con tiempo real (SSE), suscripciones
push y purga de retención.

Base de la API: `/api/content/v1`. Puerto local: `3004`.

## Índice

| Documento                                  | Contenido                                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [endpoints.md](./endpoints.md)             | Los 27 endpoints (25 de negocio o M2M y 2 de health): sesión, permisos, `Idempotency-Key`, body y query, respuestas, errores y ejemplos curl. |
| [configuracion.md](./configuracion.md)     | Cada variable de entorno, proveedores por canal (SMTP, SMS HTTP, webpush, FCM), cifrado de auditoría, retención y build args.                 |
| [implementacion.md](./implementacion.md)   | Local (Docker y pnpm), migraciones (ADR 0013), despliegue con kustomize, integración de productores por M2M y alta de un endpoint.            |
| [diagramas.md](./diagramas.md)             | Flujo de mensajes y broadcast, ciclo de vida de un mensaje, despacho con fallback, stream SSE y ER desde Prisma.                              |
| [troubleshooting.md](./troubleshooting.md) | Errores reales de configuración, API, entrega, tiempo real, purga y plantillas, más inconsistencias detectadas.                               |

## Lectura rápida

- Productores: `POST /internal/messages` con `X-Api-Key` e `Idempotency-Key`. Repetir la misma clave es seguro.
- Usuarios: `GET /notifications/me`, contador y stream SSE en `GET /notifications/me/stream`.
- **Antes de producción**: los canales por defecto son `log`, que marca los mensajes como `ACCEPTED` sin enviar nada. Ver [troubleshooting.md](./troubleshooting.md).

## Fuentes

- Código: `src/admin`, `src/messages`, `src/notifications`, `src/channels`, `src/templates`, `src/purge`, `src/config`, `prisma/schema.prisma`.
- Decisiones: `konnectere-platform/docs/adr` (0004 sesión, 0010 servicio de contenido y notificaciones, 0013 migraciones).
- Contrato resumido ya existente: [`../../README.md`](../../README.md).
