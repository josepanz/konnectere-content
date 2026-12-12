# Contribuir

Gracias por aportar. Este proyecto es parte del ecosistema **Konnectere**.

## Flujo de ramas (gitflow)

| Rama      | Rol            | Release (semantic-release) |
| --------- | -------------- | -------------------------- |
| `master`  | producción     | estable, dist-tag `latest` |
| `qa`      | pre-producción | prerelease `next`          |
| `develop` | integración    | prerelease `beta`          |

- `feature/*` y `bugfix/*` nacen de `develop` y vuelven a `develop` por PR.
- `release/*` nace de `develop`, se integra a `qa` y luego a `master`.
- `hotfix/*` nace de `master`, vuelve a `master` y se hace back-merge a `qa` y `develop`.
- Las promociones entre ramas largas se hacen con merge commit (no squash) para conservar el historial.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/): `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `ci`.
Un `!` o `BREAKING CHANGE:` en el pie sube la versión mayor. commitlint y husky validan el mensaje.

```
feat(crm): agregar filtro por estado en contactos
fix(auth): renovar sesión antes de expirar
```

## Correr en local

```bash
nvm use            # Node 24
corepack enable    # o instalar pnpm 12.29.0
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Para consumir paquetes `@josepanz/konnectere-*` hace falta un token con `read:packages`. El `.npmrc` del repo sólo
declara el registry (`@josepanz:registry=https://npm.pkg.github.com`): pnpm 12 ignora `${NODE_AUTH_TOKEN}` en el
`.npmrc` de proyecto, así que el token va por variable de entorno (nunca a disco):

```bash
# bash / git-bash (el nombre de la variable contiene `/`: usar env)
env "npm_config_//npm.pkg.github.com/:_authToken=$(gh auth token)" pnpm install
```

```powershell
# PowerShell
${env:npm_config_//npm.pkg.github.com/:_authToken} = (gh auth token)
pnpm install
```

En CI el token lo pone `actions/setup-node` (`registry-url` + `scope`) con `NODE_AUTH_TOKEN`.

## Primer release de un paquete nuevo

Si el repo publica a GitHub Packages, el **primer** release crea el paquete. Si `master`, `qa` y `develop` publican a la
vez, GitHub responde `409` en dos de ellas. Pushear **`master` primero** y, cuando su release termine, `qa` y `develop`.
El paso de publicación reintenta con backoff exponencial (`scripts/publish-with-retry.mjs`), pero el orden evita el ruido.

## Antes de abrir el PR

- lint, typecheck, test y build en verde.
- Tests nuevos o actualizados para el cambio.
- Sin secretos ni credenciales en el código.
- Descripción del PR completa (usar la plantilla).

## Propagación de un MFE al shell

Si el repo es un MFE, escribí `[auto-merge]` o `[mr]` (o `[pr]`) en el título, la descripción del PR o un commit para que la
versión que publique el merge se instale en el shell; `[skip]` o `[no-install]` lo anula. Sin palabra clave no se toca el
shell. En producción (`master`) `[auto-merge]` pasa a `[mr]`. Los canales son `beta` (develop), `next` (qa) y `latest` (master).
