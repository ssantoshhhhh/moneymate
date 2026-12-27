# syntax=docker/dockerfile:1.7
# -----------------------------------------------------------------------------
# MoneyMate backend - multi-stage build
#   build    : full toolchain (tsc, prisma CLI, tsx). Also used by the
#              `migrate` compose service to run `prisma migrate deploy` + seed.
#   runtime  : production deps only, non-root, compiled JS.
# -----------------------------------------------------------------------------
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV CI=true
# openssl: required by the Prisma schema engine used for `migrate deploy`.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npx prisma generate && npm run build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=9000
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: the postinstall `prisma generate` needs the dev-only CLI;
# the generated client is already compiled into dist/generated.
# The Prisma CLI is an optional peer of @prisma/client, so npm installs it even
# with --omit=dev; remove it (and its transitive effect/mysql2 deps) - the
# runtime only needs @prisma/client/runtime + @prisma/adapter-pg.
RUN npm ci --omit=dev --ignore-scripts \
 && npm uninstall --no-save prisma \
 && test ! -d node_modules/prisma && test ! -d node_modules/mysql2 && test ! -d node_modules/effect \
 && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/storage/reports && chown -R node:node /app/storage
USER node
EXPOSE 9000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||9000)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# exec form => node is PID 1 and receives SIGTERM for graceful shutdown.
CMD ["node", "dist/server.js"]
