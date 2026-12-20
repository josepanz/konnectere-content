# syntax=docker/dockerfile:1.7
# Plantilla Konnectere: BFF NestJS (técnica de imagen mínima, ADR 0013). Reemplazar <mod> por el id del módulo.
# Targets:
#   runtime (por defecto, última etapa): sólo lo necesario para ejecutar la app; SIN la CLI de Prisma.
#   migrate: CLI de Prisma + prisma/ + prisma.config.ts; su comando es `prisma migrate deploy` (se ejecuta como Job).
#     docker build --target migrate -t <repo>-migrate:<v> .
ARG NODE_VERSION=24
ARG PNPM_VERSION=12.29.0
ARG MODULE_ID=content
# Dependencias opcionales pesadas (ej. firebase-admin para push móvil, cientos de MB): por defecto la imagen NO las
# incluye; para una imagen con ellas: docker build --build-arg WITH_FCM=true -t <repo>:<v>-fcm .
ARG WITH_FCM=false
# OpenTelemetry (optionalDependencies @opentelemetry/*): sin esto la imagen no puede arrancar con OTEL_ENABLED=true;
# para incluirlo: docker build --build-arg WITH_OTEL=true. Cualquiera de los dos flags instala todas las opcionales.
ARG WITH_OTEL=false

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

# --- prod-deps: instalación limpia (desde `base`, NO desde `deps`: `pnpm fetch` deja ~900 paquetes en node_modules/.pnpm que
# `install --prod` desvincula pero no borra) sólo con dependencias de producción (la CLI de Prisma es devDependency) ---
FROM base AS prod-deps
ARG WITH_FCM
ARG WITH_OTEL
COPY pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* package.json ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    if [ "$WITH_FCM" = "true" ] || [ "$WITH_OTEL" = "true" ]; then opt=""; else opt="--no-optional"; fi; \
    pnpm install --frozen-lockfile --prod --ignore-scripts $opt \
    # El cliente generado importa sólo el compilador de consultas de PostgreSQL: se descartan los de otros motores.
    && find node_modules/.pnpm -path '*/@prisma/client/runtime/*' \
         \( -name '*.sqlite.*' -o -name '*.mysql.*' -o -name '*.sqlserver.*' -o -name '*.cockroachdb.*' \) -delete \
    && find node_modules/.pnpm -name '*.map' -delete

# --- migrate-deps: sólo la CLI de Prisma y su cierre de dependencias. Parte de `base` por la misma razón y reusa las versiones
# del lockfile (el manifiesto es otro, así que no puede ser --frozen-lockfile) ---
FROM base AS migrate-deps
COPY pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* package.json ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));const v=p.devDependencies.prisma;\
fs.writeFileSync('package.json',JSON.stringify({name:'migrate',version:'0.0.0',private:true,type:'module',dependencies:{prisma:v}}))" \
    && pnpm install --no-frozen-lockfile --prod \
    && find node_modules/.pnpm -name '*.map' -delete

# --- rootfs: Node + tini sin npm, corepack ni yarn (no se usan en runtime: el entrypoint es `node`; el tar embebido de npm
# trae HIGH de Trivy image); se aplana en una sola capa. `apk upgrade` aplica los parches del SO publicados después de la
# imagen base (sólo paquetes con fix) ---
FROM node:${NODE_VERSION}-alpine AS rootfs
# OS_PATCH_EPOCH (fecha UTC que pasa el CI) invalida esta capa a diario: sin él la caché de buildx reusaría el `apk upgrade` viejo.
ARG OS_PATCH_EPOCH=0
RUN echo "os-patch ${OS_PATCH_EPOCH}" \
    && apk upgrade --no-cache \
    && apk add --no-cache tini \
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
