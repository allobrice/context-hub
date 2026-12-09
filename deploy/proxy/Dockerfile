# syntax=docker/dockerfile:1
# Frontal de production : Caddy (TLS par challenge DNS-01, délégué à acme-dns) qui sert l'UI et
# relaie /api et /mcp vers le serveur. Contexte de build : la racine du dépôt.
#   docker build -f deploy/proxy/Dockerfile --build-arg CONTEXT_HUB_DOMAIN=mnemosyne.example.com .
ARG NODE_VERSION=24.22.1
ARG CADDY_VERSION=2.11

# ── UI : build Vite en mode HTTP, même origine que l'API ──
FROM node:${NODE_VERSION}-bookworm-slim AS web
ARG CONTEXT_HUB_DOMAIN
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN test -n "$CONTEXT_HUB_DOMAIN" || (echo 'build-arg CONTEXT_HUB_DOMAIN requis' >&2 && exit 1)
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@context-hub/web..."
# URL MCP affichée dans l'UI pour configurer Claude Code : celle du frontal.
ENV VITE_DATA_SOURCE=http \
    VITE_API_BASE_URL= \
    VITE_MCP_URL=https://${CONTEXT_HUB_DOMAIN}/mcp
RUN pnpm --filter @context-hub/web build

# ── Caddy avec le fournisseur DNS acme-dns (version épinglée) ──
FROM caddy:${CADDY_VERSION}-builder-alpine AS caddy
RUN xcaddy build --with github.com/caddy-dns/acmedns@v0.7.0

FROM caddy:${CADDY_VERSION}-alpine AS runtime
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY deploy/proxy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /repo/apps/web/dist /srv
EXPOSE 80 443
# Certificats et comptes ACME dans /data (volume) : à conserver, sinon Let's Encrypt est
# redemandé à chaque démarrage (limites de débit).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:8081/healthz"]
