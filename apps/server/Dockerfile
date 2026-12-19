# syntax=docker/dockerfile:1
#
# Notes server image: Hono + ws sync server, plus the built PWA in /app/public.
# Build from the repository root:
#   docker build -f apps/server/Dockerfile -t notes-server:<tag> .
#
# Both stages use node:24-bookworm-slim (glibc, linux-x64) so the prebuilt
# better-sqlite3 binary installed in the build stage loads in the runtime stage.

# ---------- build ----------
FROM node:24-bookworm-slim AS build

WORKDIR /repo
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

RUN npm i -g pnpm@11.28.5

# better-sqlite3 ships linux-x64 glibc prebuilds; keep a native toolchain in
# this stage only, in case a prebuild is ever missing for the platform.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Workspace manifests first so dependency installation is cached across
# source-only changes. Every importer in pnpm-lock.yaml must be listed here.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/markdown/package.json packages/markdown/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sync-engine/package.json packages/sync-engine/
COPY tools/notion-import/package.json tools/notion-import/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm -r --if-present run build

# Self-contained production directory: server dist + production node_modules
# (including the native better-sqlite3 binary and the workspace protocol
# package that tsup already bundles into dist).
RUN pnpm --filter @notes/server deploy --prod --legacy /out/server

# ---------- runtime ----------
FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=8787 \
    NOTES_DATA_DIR=/data \
    NOTES_STATIC_DIR=/app/public

WORKDIR /app

COPY --from=build --chown=node:node /out/server /app
COPY --from=build --chown=node:node /repo/apps/web/dist /app/public

# /data is a volume (PVC in Kubernetes). Create the directory tree owned by
# the non-root node user so a fresh Docker named volume inherits that ownership.
RUN install -d -o node -g node /data /data/vault /data/db /data/blobs

VOLUME /data
EXPOSE 8787

# node:24-bookworm-slim has no curl; node's built-in fetch is enough.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

USER node

CMD ["node", "dist/index.js"]
