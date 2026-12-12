---
name: refactor-safe
description: Refactoriza con red de seguridad de tests, en pasos pequeños.
---

1. Confirmar que hay tests verdes que cubren el comportamiento; si no, escribirlos primero.
2. Refactorizar en pasos pequeños y correr `pnpm test` y `pnpm typecheck` tras cada uno.
3. No mezclar refactor con cambios de comportamiento en el mismo commit.
4. Terminar con `pnpm lint && pnpm build`.
