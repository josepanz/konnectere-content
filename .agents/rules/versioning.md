# Versionado y ramas

- Ramas largas: `master` (producción), `qa`, `develop`. Nunca existe `main`.
- `feature/*` y `bugfix/*` desde `develop` hacia `develop`; `release/*` desde `develop` hacia `qa` y luego `master`;
  `hotfix/*` desde `master` hacia `master` con back-merge a `qa` y `develop`.
- semantic-release: `master` = estable (`latest`), `qa` = prerelease `next`, `develop` = prerelease `beta`.
- Conventional Commits: `feat` = minor, `fix`/`perf` = patch, `!` o `BREAKING CHANGE` = major.
- Nunca editar manualmente `CHANGELOG.md` ni la versión de `package.json`.
- Los scripts `.sh` deben tener modo ejecutable en git (`git update-index --chmod=+x`).
