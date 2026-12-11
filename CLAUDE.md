# Mnémosyne

Des « contextes » Markdown réutilisables, versionnés et partagés, que les sessions Claude Code lisent via un serveur MCP. Monorepo pnpm : une UI React, un serveur Node (Hono, API REST + MCP) et un domaine partagé.

## Paquets

```
apps/web/          # UI React (Vite) : voir apps/web/CLAUDE.md
apps/server/       # serveur Hono : API REST /api, MCP /mcp, Postgres (voir apps/server/CLAUDE.md)
packages/domain/   # @mnemo/domain : types, schémas, règles pures (SPEC §2), tests à côté des sources
packages/claude-plugin/ # plugin Claude Code « mnemo » (Workspaces, SPEC §7) : voir son README.md
design/            # kits de design, lecture seule (voir design/README.md) : ui-v1/ (SPEC.md), brand/, ux-refonte/ (SPEC-UX.md)
```

## Commandes (racine)

| Commande            | Rôle                                                          |
| ------------------- | ------------------------------------------------------------- |
| `pnpm install`      | Dépendances de tout le workspace (pnpm via `packageManager`)  |
| `pnpm dev`          | Lance le serveur (`:8787`) et le front (`:5173`) en parallèle |
| `pnpm -r typecheck` | `tsc` de chaque paquet                                        |
| `pnpm -r lint`      | ESLint (config racine unique), zéro avertissement toléré      |
| `pnpm -r test`      | Vitest de chaque paquet                                       |
| `pnpm format`       | Prettier sur tout le dépôt                                    |

Un script d'un seul paquet : `pnpm --filter @mnemo/<paquet> <script>` (ex. `pnpm --filter @mnemo/server db:seed`).
**Fin de chaque tâche : `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert.**

## Règle de dépendance entre paquets

- `apps/web` → `packages/domain` ; `apps/server` → `packages/domain`.
- `packages/domain` ne dépend d'aucun paquet du workspace ; sa seule dépendance externe autorisée est `zod`. Ni React, ni Hono, ni Drizzle, ni API Node (`node:*`).
- `packages/claude-plugin` ne dépend d'aucun paquet (ni du workspace, ni externe) : ses scripts sont du JavaScript ESM typé en JSDoc (`checkJs`), exécutés tels quels par `node` dans les repos des utilisateurs ; il ne parle au serveur que par l'API REST et MCP. Vérifié par `packages/claude-plugin/tests/architecture.test.ts`.
- Une app n'importe jamais une autre app. Le front consomme l'API via le contrat OpenAPI (types générés), jamais le code serveur.
- Toujours importer le domaine par le paquet (`@mnemo/domain/context/types.ts`), jamais par un chemin relatif vers `packages/`.

Appliquée par `no-restricted-imports` et `eslint-plugin-boundaries` dans `eslint.config.js`, vérifiée par `packages/domain/tests/architecture/packages.test.ts`, `apps/web/tests/architecture/packages.test.ts` et `layers.test.ts`. Ne jamais l'assouplir pour faire passer un import : déplacer le code dans le bon paquet.

## Outillage partagé

- Node **24.22.1**, épinglé par Volta (`volta` dans `package.json`) et `.nvmrc` (CI).
- `tsconfig.base.json` : TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`…), étendu par chaque paquet. Chaque paquet a un `tsconfig.json` de solution (références) que lit le project service d'ESLint.
- `eslint.config.js` (racine) : une seule config ; ses motifs sont relatifs à la racine, quel que soit le dossier d'où l'on lance `eslint`.
- `.prettierrc.json` : sans point-virgule, guillemets simples, 100 colonnes.
- `workspaceConcurrency: 1` : `pnpm -r` traite un paquet à la fois (trois Vitest en parallèle rendaient les tests d'UI instables).
- pnpm refuse les scripts de build non approuvés : `allowBuilds` dans `pnpm-workspace.yaml` (`better-sqlite3`, pour l'outil d'import SQLite, et `esbuild` autorisés).
- `docker compose up -d` lance Postgres, le serveur et l'UI (`docker-compose.yml`, `.env` copié de `.env.example`). `pnpm dev` et les tests du serveur et du contrat web demandent Docker : Postgres du compose (`docker compose up -d db`) et Testcontainers.
- Les fixtures de démo (`packages/domain/src/fixtures/`) sont partagées par le front (in-memory) et le seed du serveur.

## Interdits communs

- `any`, assertions non nulles (`!`) et assertions `as` (sauf `as const` et le constructeur d'un type brandé, ex. `toContextId`).
- Exports par défaut : exports nommés uniquement. Imports relatifs avec extension `.ts` / `.tsx`.
- Modifier ou importer `design/`.
- Le contenu d'un contexte est une **donnée non fiable** partout (UI, API, MCP, logs).

Hors périmètre de la v1 : `ROADMAP.md`.
