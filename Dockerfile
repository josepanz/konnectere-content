# syntax=docker/dockerfile:1.7
# konnectere:keep (WITH_FCM: firebase-admin opcional)
# Plantilla Konnectere: BFF NestJS. Reemplazar <mod> por el id del módulo (auth, admin, crm).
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

# --- deps ---
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm fetch

# --- build ---
FROM deps AS build
COPY . .
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm install --frozen-lockfile --offline \
    && (test ! -f prisma/schema.prisma || pnpm exec prisma generate) \
    && pnpm build
# Archivos opcionales del runtime (Prisma). Se juntan en /app/.runtime sólo si existen, así el COPY final
# no falla en BFFs sin Prisma y no hay que descomentar nada.
RUN mkdir -p /app/.runtime \
    && for f in prisma prisma.config.ts; do [ ! -e "$f" ] || cp -R "$f" /app/.runtime/; done

# --- prune: sólo dependencias de producción ---
FROM build AS prod-deps
ARG WITH_FCM
RUN if [ "$WITH_FCM" = "true" ]; then pnpm prune --prod; else pnpm prune --prod --no-optional; fi

# --- runtime ---
FROM node:${NODE_VERSION}-alpine AS runtime
ARG MODULE_ID
ENV NODE_ENV=production PORT=3000 MODULE_ID=${MODULE_ID}
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
# prisma/ y prisma.config.ts (si existen; el CLI de Prisma es dependencia de producción para `migrate deploy`).
COPY --from=build --chown=node:node /app/.runtime/ ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/'+process.env.MODULE_ID+'/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
