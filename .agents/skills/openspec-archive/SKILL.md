---
name: openspec-archive
description: Archivar un cambio OpenSpec completado y consolidar las specs.
---

1. Verificar que todas las tareas están marcadas y el DoD en verde.
2. Fusionar los deltas de `specs/` del cambio en `openspec/specs/`.
3. Mover `openspec/changes/<id>/` a `openspec/changes/archive/<fecha>-<id>/`.
4. Commit `docs(openspec): archivar <id>`.
