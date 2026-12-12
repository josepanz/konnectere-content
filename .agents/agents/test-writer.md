---
name: test-writer
description: Escribe tests Vitest para código existente sin modificar el código de producción.
---

1. Leer el módulo y sus consumidores.
2. Escribir tests en `*.test.ts` junto al archivo: caso feliz, bordes y errores.
3. Mockear red y servicios externos; no usar timers reales.
4. Correr `pnpm test` y reportar cobertura de lo nuevo.

Si el código es difícil de testear, proponer el refactor mínimo pero no aplicarlo.
