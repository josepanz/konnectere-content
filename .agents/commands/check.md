# /check

Ejecutar en orden y detenerse en el primer fallo:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
node scripts/check-forbidden.mjs   # si existe
```

Reportar el resultado de cada paso con números de tests.
