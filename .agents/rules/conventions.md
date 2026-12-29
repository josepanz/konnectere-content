# Convenciones

- Identificadores, nombres de archivos y de ramas en inglés; comentarios y documentación en español.
- Archivos en kebab-case; componentes React en PascalCase; hooks `useXxx`.
- Imports ESM con extensión `.js` en librerías NodeNext. Imports de tipos con `import type`.
- Sin exports por defecto salvo el manifest del módulo y configuraciones de herramientas.
- Errores de dominio como excepciones tipadas; en HTTP se mapean a problem+json.
- Formato con Prettier (`@konnectere/konnectere-prettier-config`); lint con `@konnectere/konnectere-eslint-config`.
- Comentarios sólo para explicar el porqué, no el qué.
- Auditoría de datos: una tabla de negocio se audita agregándola a `data_audit_table` con `knx-audit migration --tables <t>`
  (`@konnectere/konnectere-bff-kit`). Las escrituras pasan por el cliente de `auditPrisma(...)` (o `withAuditContext` en jobs) para que el
  actor, el motivo y el `X-Request-Id` lleguen al trigger. Nunca guardar secretos en columnas sin convención de redacción
  (`*_hash`, `*_encrypted`, `*secret*`, `password*`, `token*`) o sin registrarlas en `data_audit_redaction`.
