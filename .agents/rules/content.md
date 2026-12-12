# Reglas de konnectere-content

- La API interna (`/internal/*`) sólo se autentica con `ServiceAuthGuard`; nunca con sesión. No se publica en el ingress.
- Todo envío M2M pasa por `MessageService.send` (idempotencia + ledger). No llamar a un provider desde un controller.
- Los providers nuevos implementan la interfaz del canal y se registran en `src/channels/catalog.ts`; nada fuera del
  catálogo conoce un proveedor concreto.
- Un placeholder de plantilla siempre se escapa por contexto (`renderTemplate`); el asunto nunca admite CR/LF.
- No loguear contenido de mensajes, destinatarios completos, claves ni cookies. El ledger guarda destinatarios enmascarados.
- El contenido sólo se persiste con `contentPolicy=AUDIT`, cifrado con `ContentCipher` y con vencimiento.
- La persistencia pasa por `ContentRepository`; los tests usan `MemoryContentRepository` y deben reflejar el comportamiento de Prisma.
- Un cambio de esquema = migración nueva (`pnpm db:migrate:dev`); nunca editar una migración aplicada.
