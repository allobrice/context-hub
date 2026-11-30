# syntax=docker/dockerfile:1
# UI Context Hub : build Vite (données HTTP), servi par Caddy. Contexte de build : la racine du dépôt.
#   docker build -f apps/web/Dockerfile .
ARG NODE_VERSION=24.22.1

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@context-hub/web..."
# Même origine que l'API (Caddy relaie /api) ; URL MCP affichée dans l'UI pour configurer Claude Code.
ENV VITE_DATA_SOURCE=http \
    VITE_API_BASE_URL= \
    VITE_MCP_URL=http://127.0.0.1:8787/mcp
RUN pnpm --filter @context-hub/web build

FROM caddy:2.11-alpine AS runtime
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
# Utilisateur non-root ; port non privilégié ; aucun état à écrire (admin et HTTPS automatique coupés).
ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp
USER nobody
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
