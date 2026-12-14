# Aniron MCP server (Streamable HTTP) — apps/mcp
#
# BUILD CONTEXT IS THE REPOSITORY ROOT, not this directory:
#   docker build -f apps/mcp/Dockerfile -t aniron-mcp .
# (pnpm workspace: the build needs pnpm-workspace.yaml and the root pnpm-lock.yaml.)
#
# Stateless and read-only: no database, no secrets baked in. It only calls the public Aniron
# API at ANIRON_API_BASE_URL. Same conventions as apps/api/Dockerfile: Debian slim base, pnpm
# only in the builder, non-root `node` user, probe with node's fetch (no curl in -slim).
#
# PORT is honored at runtime. Local default 4200; ECS sets PORT=80 together with the task-scoped
# net.ipv4.ip_unprivileged_port_start sysctl so the non-root user may bind it.
#
# Image targets: builder (not shipped), runtime (default, last stage).

FROM node:26-slim AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS builder
RUN npm install -g pnpm@10.15.0 && npm cache clean --force

# Manifests first (cache), and EVERY workspace manifest: pnpm validates the lockfile importers
# against the workspace even for a filtered install.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/portal/package.json apps/portal/
COPY apps/mcp/package.json apps/mcp/
RUN pnpm install --frozen-lockfile --filter "@aniron/mcp..."

COPY tsconfig.base.json ./
COPY apps/mcp apps/mcp
RUN pnpm --filter @aniron/mcp build
# Self-contained production tree (copied, not symlinked). --legacy: required on pnpm 10 for a
# non-injected workspace.
RUN pnpm deploy --legacy --filter=@aniron/mcp --prod /prod/mcp

FROM base AS runtime
ARG SOURCE_REVISION=""
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
LABEL ai.rhodes.image.role="mcp"

ENV NODE_ENV=production \
    PORT=4200 \
    ANIRON_API_BASE_URL=http://localhost:4100

# The serving process never runs npm/pnpm/corepack; do not ship them.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=builder --chown=node:node /prod/mcp/node_modules ./node_modules
COPY --from=builder --chown=node:node /prod/mcp/package.json ./package.json
COPY --from=builder --chown=node:node /app/apps/mcp/dist ./dist

USER node
EXPOSE 4200

# /healthz is unauthenticated and not rate limited; usable as container/ALB probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4200)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/http.js"]
