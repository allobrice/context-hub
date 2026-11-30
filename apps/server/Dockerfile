# syntax=docker/dockerfile:1
# Serveur Context Hub (API REST /api, MCP /mcp). Contexte de build : la racine du dépôt.
#   docker build -f apps/server/Dockerfile .
# Node aligné sur Volta (package.json) et .nvmrc.
ARG NODE_VERSION=24.22.1

# ── Dépendances : téléchargées d'après le seul lockfile (couche en cache tant qu'il ne change pas) ──
FROM node:${NODE_VERSION}-bookworm-slim AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch --prod

# ── Paquet déployable : le serveur, ses dépendances de production et le domaine ──
FROM deps AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @context-hub/server deploy --prod /out

# ── Image d'exécution ──
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    CONTEXT_HUB_HOST=0.0.0.0 \
    CONTEXT_HUB_PORT=8787
WORKDIR /app
# Fichiers à root, en lecture seule pour l'utilisateur qui exécute le serveur.
COPY --from=build /out ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8787/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# tsx exécute les sources TypeScript (serveur et domaine) sans étape de build. Les migrations
# s'appliquent au démarrage. Scripts d'administration : voir README (docker compose exec server …).
CMD ["node", "--import", "tsx", "src/main.ts"]
