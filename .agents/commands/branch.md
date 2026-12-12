# /branch

Crear una rama de trabajo siguiendo gitflow.

1. `git fetch origin && git switch develop && git pull --ff-only`.
2. Nombre: `feature/<slug>` o `bugfix/<slug>` en inglés y kebab-case.
3. `git switch -c <nombre>`.
   Hotfix: partir de `master` con `hotfix/<slug>`.
