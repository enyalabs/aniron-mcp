# Aniron MCP server (Streamable HTTP).
#   docker build -t aniron-mcp .
#
# Stateless and read-only: no database, no secrets baked in. It only calls the public Aniron
# API at ANIRON_API_BASE_URL. Debian slim base, pnpm only in the builder, non-root `node` user,
# probe with node's fetch (no curl in -slim).
#
# PORT is honored at runtime (default 4200). To bind a port below 1024 as the non-root user,
# set the net.ipv4.ip_unprivileged_port_start sysctl on the container.

FROM node:26-slim AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS builder
RUN npm install -g pnpm@10.15.0 && npm cache clean --force
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json tsconfig.json tsconfig.build.json ./
COPY src src
RUN pnpm build
RUN pnpm prune --prod

FROM base AS runtime
ARG SOURCE_REVISION=""
LABEL org.opencontainers.image.revision=$SOURCE_REVISION

ENV NODE_ENV=production \
    PORT=4200 \
    ANIRON_API_BASE_URL=https://api.aniron.ai

# The serving process never runs npm/pnpm/corepack; do not ship them.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/dist ./dist

USER node
EXPOSE 4200

# /healthz is unauthenticated and not rate limited; usable as container/LB probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4200)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/http.js"]
