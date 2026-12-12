# syntax=docker/dockerfile:1.7
# konnectere:keep (WITH_FCM: firebase-admin opcional; target `migrate`: imagen de migraciones de Prisma)
# Plantilla Konnectere: BFF NestJS con Prisma. Dos targets:
#   runtime (por defecto, última etapa): sólo lo necesario para ejecutar la app; SIN la CLI de Prisma.
#   migrate: CLI de Prisma + prisma/ + prisma.config.ts; su comando es `prisma migrate deploy` (se ejecuta como Job).
#     docker build --target migrate -t konnectere-content-migrate:<v> .
ARG NODE_VERSION=24
ARG PNPM_VERSION=12.29.0
ARG MODULE_ID=content
# FCM (push móvil) es opcional: firebase-admin pesa cientos de MB. Por defecto la imagen NO lo incluye;
# para una imagen con FCM: docker build --build-arg WITH_FCM=true -t konnectere-content:<v>-fcm .
ARG WITH_FCM=false

FROM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
WORKDIR /app

# --- deps: descarga el store completo desde el lockfile (cacheable) ---
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm fetch

# --- build: compila TypeScript y genera el cliente de Prisma (sólo descarta lo que no pasa al runtime) ---
FROM deps AS build
COPY . .
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm install --frozen-lockfile --prefer-offline \
    && (test ! -f prisma/schema.prisma || pnpm exec prisma generate) \
    && pnpm build

# --- prod-deps: instalación limpia sólo con dependencias de producción (la CLI de Prisma es devDependency) ---
FROM deps AS prod-deps
ARG WITH_FCM
COPY package.json ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    if [ "$WITH_FCM" = "true" ]; then opt=""; else opt="--no-optional"; fi; \
    pnpm install --frozen-lockfile --prefer-offline --prod --ignore-scripts $opt \
    # El cliente generado importa sólo el compilador de consultas de PostgreSQL: se descartan los de otros motores.
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*.sqlite.*' -o -name '*.mysql.*' -o -name '*.sqlserver.*' -o -name '*.cockroachdb.*' \) -delete \
    # @prisma/client declara a `prisma` (CLI) como peer: pnpm lo resuelve dentro del grafo de producción junto con su cierre
    # (studio, engines, config, effect, typescript). El runtime sólo usa el cliente generado: se descartan (ver target migrate).
    && (cd node_modules/.pnpm && rm -rf prisma@* @prisma+studio-core@* @prisma+engines@* @prisma+config@* effect@* typescript@* @typescript+*) \
    && find node_modules/.pnpm -name '*.map' -delete

# --- migrate-deps: sólo la CLI de Prisma y su cierre de dependencias. Reusa las versiones del lockfile (hay un
# manifiesto distinto, así que no puede ser --frozen-lockfile) y el store ya descargado; sólo consulta el registro por metadatos ---
FROM deps AS migrate-deps
COPY package.json ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));const v=p.devDependencies.prisma;\
fs.writeFileSync('package.json',JSON.stringify({name:'migrate',version:'0.0.0',private:true,type:'module',dependencies:{prisma:v}}))" \
    && pnpm install --no-frozen-lockfile --prefer-offline --prod \
    && find node_modules/.pnpm -name '*.map' -delete

# --- rootfs: Node + tini sin npm, corepack ni yarn (no se usan en runtime); se aplana en una sola capa ---
FROM node:${NODE_VERSION}-alpine AS rootfs
RUN apk add --no-cache tini \
    && rm -rf /usr/local/lib/node_modules /usr/local/include /usr/local/bin/npm /usr/local/bin/npx \
              /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /tmp/* /var/cache/apk/*

FROM scratch AS runtime-base
COPY --from=rootfs / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /app

# --- migrate: `prisma migrate deploy` (idempotente). DATABASE_URL llega por entorno (Secret en k8s). ---
FROM runtime-base AS migrate
ENV NODE_ENV=production CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
COPY --from=migrate-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma.config.ts ./
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# --- runtime: la app. No migra al arrancar (ver target migrate) ---
FROM runtime-base AS runtime
ARG MODULE_ID
ENV NODE_ENV=production PORT=3000 MODULE_ID=${MODULE_ID}
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/'+process.env.MODULE_ID+'/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
