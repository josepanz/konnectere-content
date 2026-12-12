# Calidad

Definition of Done de todo cambio:

1. `pnpm lint` sin errores.
2. `pnpm typecheck` sin errores.
3. `pnpm test` en verde, con tests nuevos para la lógica nueva (casos felices y bordes).
4. `pnpm build` en verde.
5. `node scripts/check-forbidden.mjs` (si existe) sin coincidencias.
6. Commits convencionales; PR con descripción y checklist.

Los tests no dependen de red ni de servicios externos (mockear fetch, Redis y el proveedor de identidad).
