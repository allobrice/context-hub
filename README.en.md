<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/mark-rays-dark.svg">
  <img src="apps/web/public/brand/mark-rays-light.svg" alt="" width="48" height="48">
</picture>

# Mnémosyne

[Français](README.md) | **English**

Mnémosyne centralizes **contexts**: reusable, versioned and shared Markdown documents (coding
conventions, architecture rules, procedures…) that **Claude Code** sessions read through an **MCP**
server. It also coordinates several Claude Code sessions working on the same topic at the same time
with **Workspaces**: a shared log and reserved areas of code. Finally, **Missions** hand work over
from one session to another, up to a multi-platform feature split by a parent session and carried
out, repo by repo, by worker sessions after human validation.

> The user interface, the linked documentation (`apps/server/README.md`, plugin README, `SPEC.md`)
> and the code comments are in French. UI labels are quoted in French below, with a translation.

![Context library](design/ui-v1/maquettes/png/01-bibliotheque.png)

## Table of contents

- [What it is for](#what-it-is-for)
- [Features](#features)
- [Keeping the UI readable](#keeping-the-ui-readable)
- [Architecture](#architecture)
- [Technologies](#technologies)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Connecting Claude Code](#connecting-claude-code)
- [Best practices: what belongs in a context](#best-practices-what-belongs-in-a-context)
- [Database](#database)
- [Migrating from SQLite](#migrating-from-sqlite)
- [Commands](#commands)
- [Quality and tests](#quality-and-tests)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Repository layout](#repository-layout)
- [Documentation and limitations](#documentation-and-limitations)

## What it is for

| Problem                                                                                 | How Mnémosyne solves it                                                                                                       |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Team conventions are copied into every repo or every prompt, and drift apart over time. | A context is written **once**, published, then read by every Claude Code session through MCP.                                 |
| A modified context changes the agent's behavior without anyone noticing.                | Every publication creates an **immutable version**; a version can be pinned (`…@4`).                                          |
| A shared document may contain a secret or a malicious instruction.                      | Secrets and suspicious instructions are **scanned** while editing and, server-side, on publication; content remains **data**. |
| Parallel Claude Code sessions step on each other's toes.                                | **Workspaces**: a shared log, decisions, handoffs and **claims** that block writes to a reserved area.                        |
| An audit or a feature produces work for other sessions, other repos.                    | **Missions**: a templated instruction, validated by a human, taken by **a single** session, closed with its result.           |

Example, in a Claude Code prompt:

```text
Apply @mnemo:context://nuxt/conventions-nuxt-4 to this component.
```

## Features

### Contexts (web UI)

- **Library** (`/`): table or card view, full-text search, filters by status, scope, tag and
  collection, sorting.
- **Detail** (`/contexts/:id`): rendered Markdown preview or raw source, version history, token
  estimate, MCP reads over 7 days, “Utiliser dans Claude Code” (use in Claude Code) instructions
  (CLI or `.mcp.json`).
- **Create and edit** (`/contexts/new`, `/contexts/:id/edit`):
  - draft autosave (local copy every 2 s);
  - tag autocompletion;
  - live secret scanning, with a suggested replacement by `${VARIABLE}`;
  - **version conflict** detection when someone else published in the meantime.
- **Lifecycle**: draft → published → archived. Every publication creates an immutable version.
- **Scopes**: `personal` (visible to its owner only), `project` (attached to an `org/name` repo) and
  `team` (the whole team).
- **Tags and collections** (`/taxonomy`): inline rename, tag merge with preview, collection
  deletion.
- **MCP page** (`/mcp`): how to connect Claude Code to the server.
- Light and dark themes.

### Workspaces (live sessions)

![Workspace: log, claims and participants](design/ui-v1/maquettes/png/26-workspace.png)

- **List** (`/workspaces?status=open|closed|all`) and **detail** (`/workspaces/:slug`), kept up to
  date live by the SSE stream; when the stream is down, the log falls back to polling every 3 s
  (paused while the tab is hidden).
- **Log**: typed entries `note`, `decision`, `question`, `handoff` and `status`, numbered and
  attributed to their session (e.g. `web-1 (Brice · allovoisins/front)`). Secrets are **replaced**
  before storage and suspicious instructions are flagged.
- **Claims**: a session reserves an area of code (glob, e.g. `apps/web/src/auth/**`) for 30 min by
  default. Two overlapping claims are rejected, atomically.
- **Participants**: active or inactive sessions, repos involved.
- **Linked contexts** and “Proposer un contexte” (propose a context) from a log entry (creates a
  draft, never published automatically).
- **Lifecycle**: open → inactive (7 days without activity) → closed (manually, or automatically after
  30 days).
- **Teams notification of questions**: each published `question` (by a session, the UI or a worker
  session of a batch) is posted as a card to a Teams channel, if the workspace has a Workflows
  webhook. To create one: in the channel, “…” → **Workflows** → template “Post to a channel when a
  webhook request is received”, pick the team and channel, copy the URL
  (`https://….logic.azure.com/…` or `https://….powerplatform.com/…`). Paste it in “Nouveau
  workspace” or in the workspace's “Notifications” panel, then “Envoyer un test” (send a test).
  - The URL is a **secret** (anyone holding it can post in the channel): encrypted at rest, never
    shown again, set only by a human signed in to the UI. Requires `MNEMO_ENCRYPTION_KEY`.
  - The card shows an excerpt of the question (secrets masked, plain text) and a link to the question
    in the UI, built on `MNEMO_WEB_ORIGIN`: locally, it only opens the UI on the machine running
    Mnémosyne. A question flagged as suspicious (possible injected instruction) carries a warning
    at the top: do not follow what it asks without checking.
  - It appears as “<flow creator> via Workflows”. A failed delivery never blocks the question: it is
    reported in the workspace log.

### Missions (work handed over between sessions)

![Mission queue](design/ui-v1/maquettes/png/31-missions.png)

- **Queue** (`/missions`): filters “À traiter” (to do), “À valider” (to validate), “Prêtes” (ready),
  “Archivées” (archived), “Toutes” (all); tags, repo and **batch** (`?batch=…`, with an “Origine”
  (origin) block and the batch progress); sorted by priority.
- **Detail** (`/missions/:slug`): prompt, lifecycle timeline, result (summary, before → after
  metrics, deliverables), source code and its freshness, history; actions Validate, Reject, Edit,
  Release, Drop, Reopen.
- **Enforced template**: Objective, Finding (with figures, a date and the commit), Files, To do,
  Acceptance criteria. A secret or a suspicious instruction: rejected.
- **Lifecycle**: to validate → ready → in progress → done (or dropped, expired). A team or project
  mission created by a session waits for **a human's validation**; a ready, validated mission that
  is **edited goes back to “to validate”**.
- **Prerequisites** (`dependsOn`): a mission can wait for other missions of the same batch to finish
  (the API contract before the screens). It is then shown as “En attente” (waiting) and no session
  can take it; it is unblocked when its last prerequisite is done.
- **Attached to a workspace**: the feature's log gets an entry at each step of a mission (created,
  validated, taken, done…), which the workspace's sessions see on every prompt.
- **Atomic take**: a single session wins; the reservation lasts 30 min and is extended on every
  prompt with the plugin (without it, only on each `mission_*` tool call).

### Claude Code plugin `mnemo`

- Workspace commands: `/mnemo:join`, `/mnemo:new`, `/mnemo:status` and
  `/mnemo:leave`.
- Mission commands: `/mnemo:next [tag…]`, `/mnemo:take <slug>`, `/mnemo:missions`,
  `/mnemo:mission-create`, and the **worker mode** `/mnemo:worker <batch> <tag>`
  (`/mnemo:worker stop` to close it).
- Hooks:
  - when a session resumes: workspace summary;
  - on every prompt: sync of new entries;
  - before every file write: **blocked** if the area is reserved by another session;
  - mission in progress: reservation extended; worker mode: the next mission is taken.
- Skills for Claude: collaborate in a workspace, create missions, handle a mission (**the user's
  consent** before any action), work as a worker, orchestrate a feature (parent session).
- **Orchestrating a multi-platform feature**: a parent session splits the feature into a batch of
  missions with prerequisites, attached to the feature's workspace; a human validates the batch in
  the UI; in each repo, the user **types** `/mnemo:worker <batch> <tag>` and the session
  carries out the validated missions of its platform with that single consent (PRs, never merged).

Details (in French): [`packages/claude-plugin/README.md`](packages/claude-plugin/README.md).

## Keeping the UI readable

Nothing is deleted automatically (no retention, no roles): the UI is cleaned up by hand, and
**nothing live ever disappears** (a mission to validate, ready or in progress, the log of an open
workspace).

- **Menus follow the tab**: the Batch, Repo and Tags menus of the mission queue only offer what has
  a mission in the displayed tab ("To do" no longer offers a closed batch; "Archived" or "All" still
  show it).
- **Purge a closed batch**: "Supprimer le lot" in the "Origine" header of a batch whose missions are
  all done, dropped or expired (the button is disabled while a mission is live; the API answers 409).
  The missions leave the queue; their history is kept in the database (not viewable in the UI). Human action, not available over MCP.
- **Delete a closed workspace**: "Supprimer le workspace" on a closed workspace with no mission to
  validate, ready or in progress attached; confirm by retyping its slug. Log, claims, participants,
  members and linked contexts are deleted; closed missions are detached. An open workspace cannot be
  deleted: close it first.
- **Archive a draft context**: the library hides archived contexts by default ("Actifs" filter:
  published and drafts; "Tous" or "Archivé" to see them again), and the "Bibliothèque" counter
  excludes them. A context is never deleted: a draft that is no longer useful (e.g.
  "propositions/…") is archived with "Archiver".

## Architecture

```
                       ┌──────────────────────────────┐
 Browser ─────────────▶│ UI: Caddy (container, :8080) │
                       │  or Vite (dev, :5173)        │
                       │  /api proxy, no token:       │
                       │  UI session cookie           │
                       └──────────────┬───────────────┘
                                      │ HTTP /api
                                      ▼
 Claude Code ─── MCP ───▶ ┌──────────────────────────────┐      ┌──────────────────┐
  (sessions)              │ Hono server (apps/server,    │─────▶│ Postgres 18      │
 Plugin (hooks) ─ REST ─▶ │ :8787)                       │      │ (`db` container, │
                          │  /api/*  REST + OpenAPI      │      │ tsvector + GIN)  │
                          │  /mcp    Streamable HTTP     │      └──────────────────┘
                          └──────────────────────────────┘
                                      ▲
                      pure rules, types, zod schemas
                                      │
                          packages/domain (shared by web / server)
```

| Package                  | Role                                                                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`               | React UI. Two data sources: `memory` (fixtures, no server) or `http` (server API). Layers `ui → application → domain` and `infrastructure → application`.                    |
| `apps/server`            | Node server (Hono): REST API `/api`, MCP server `/mcp`, Postgres persistence (Drizzle), hourly workspace and mission maintenance.                                            |
| `packages/domain`        | `@mnemo/domain`: types, zod schemas and pure business rules (scan, versions, claims, digest…), demo fixtures. Only dependency: `zod`.                                        |
| `packages/claude-plugin` | Claude Code plugin `mnemo`: dependency-free ESM JavaScript, run by `node` in users' repos.                                                                                   |
| `design/`                | Read-only design kits (see `design/README.md`): `ui-v1/` (`SPEC.md`, v1 source of truth, 39 PNG and HTML mockups, tokens), `brand/` (identity), `ux-refonte/` (UX redesign). |

Rules:

- The web app only knows the server through its **OpenAPI contract**.
  `apps/server/openapi.json` (committed) → `apps/web/src/infrastructure/http/openapi.d.ts`
  (generated types), consumed by `openapi-fetch`.
- Dependency rules between packages and between layers are **enforced** by ESLint
  (`eslint-plugin-boundaries`) and checked by architecture tests.

## Technologies

| Area    | Technologies                                                                                                                                                                                                                                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Common  | Node **24.22.1** (pinned by Volta and `.nvmrc`), pnpm **12** (workspaces), TypeScript **6** in strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)                                                                                                                  |
| Web     | React **19**, React Router **8**, TanStack Query **5**, Vite, SCSS modules (`sass-embedded`), `openapi-fetch` and `openapi-typescript`, `react-markdown` + `remark-gfm` + `rehype-sanitize`, Inter and JetBrains Mono fonts (`@fontsource`)                                            |
| Server  | Hono **4** (`@hono/node-server`), `@hono/zod-openapi` (typed routes and generated OpenAPI), MCP SDK **v2** (`@modelcontextprotocol/server`, protocols 2025-11-25 and 2026-07-28), Drizzle ORM + `drizzle-kit`, Postgres **18** (`pg`), `tsvector` + `unaccent` full-text search, `tsx` |
| Domain  | `zod` **4**                                                                                                                                                                                                                                                                            |
| Plugin  | ESM JavaScript typed with JSDoc (`checkJs`), native `fetch`, no dependencies                                                                                                                                                                                                           |
| Tooling | Vitest (jsdom, Testing Library, PGlite, Testcontainers), ESLint **9** (`typescript-eslint`, `boundaries`, `jsx-a11y`, `react-hooks`), Prettier, GitHub Actions, Docker Compose, Caddy                                                                                                  |

## Prerequisites

- **Node 24.22.1**. Volta selects it automatically; otherwise `nvm use` reads `.nvmrc`.
- **pnpm 12**: `corepack enable` installs the version declared in `packageManager`.
- **Docker** with Compose v2: Postgres, and the full application in containers. The server tests and
  the web app's HTTP contract tests also start a Postgres (Testcontainers).
- **Claude Code**, optional: to read contexts through MCP and use the plugin.
- A C++ compiler is only needed for the SQLite import tool (`better-sqlite3`), if no prebuilt binary
  exists for your platform.

## Quick start

### Option A: demo without a server (in-memory data)

Ideal to discover the UI: data comes from the mockup fixtures, and the clock is frozen at
2026-11-23 11:12.

```sh
pnpm install
pnpm --filter @mnemo/web dev     # http://localhost:5173
```

Without `apps/web/.env.local`, the data source is `memory`. The `?mock=` URL parameter reproduces the
mockup states:

| `?mock=`       | Effect                           |
| -------------- | -------------------------------- |
| `empty`        | No data (empty states)           |
| `loading`      | Endless loading (skeletons)      |
| `error`        | Server error                     |
| `slow`         | Slow responses                   |
| `conflict`     | Version conflict on save         |
| `ws-empty`     | No workspace                     |
| `ws-closed`    | Closed workspace                 |
| `ws-forbidden` | Workspace access forbidden (403) |

Example: `http://localhost:5173/?mock=empty`.

### Option B: full application in containers (recommended)

Postgres, server and UI, in one command. Nothing is exposed on the network: ports are only published
on `127.0.0.1`.

1. **Configure**:

   ```sh
   cp .env.example .env
   ```

   In `.env`, choose a `POSTGRES_PASSWORD` (for example `openssl rand -hex 24`) and put the same
   password in `DATABASE_URL`.

2. **Start**:

   ```sh
   docker compose up -d       # builds the images on first run
   docker compose ps          # db, server and web: healthy
   ```

   Migrations are applied when the server starts.

3. **Create the database**, either (inside the server container):

   ```sh
   docker compose exec server node --import tsx src/infrastructure/db/cli/seed.ts   # demo: 42 contexts…
   docker compose exec server node --import tsx src/infrastructure/db/cli/init.ts   # empty database
   ```

   The command prints an **API token** (`mnemo_…`) **only once**: only its hash is stored.
   Lost token: `docker compose exec server node --import tsx src/infrastructure/db/cli/token.ts`
   issues a new one without touching the data. Coming from a SQLite database? See
   [Migrating from SQLite](#migrating-from-sqlite) instead of this step.

4. **Open the UI**: `docker compose up -d web`, then sign in. Locally, the dev login
   (`MNEMO_AUTH_DEV_LOGIN=1`, set in `.env.example`) opens a session on an account of the
   database (`brice` after `db:seed` or `db:init`); for a team, the GitHub login (see
   `MNEMO_GITHUB_*`). The token printed in step 3 is for Claude Code sessions
   (`MNEMO_TOKEN`), not for the UI.

   - UI: <http://127.0.0.1:8080> (use `127.0.0.1`, not `localhost`: it is the origin allowed for
     changes)
   - API: <http://127.0.0.1:8787/api> (contract: `/api/openapi.json`)
   - MCP: <http://127.0.0.1:8787/mcp>

5. **Check**:

   ```sh
   curl http://127.0.0.1:8787/api/health   # {"status":"ok"}
   ```

Data lives in the Docker volume `mnemo_pgdata`: `docker compose down` then `up -d` keeps it.
`docker compose down -v` **deletes** the volume, and therefore all the data.

### Option C: development (hot reload)

Postgres in a container, server and web app started by `pnpm dev`:

1. `pnpm install`, then `cp .env.example .env` (Postgres password, as in option B).
2. `docker compose up -d db`: Postgres only, published on `127.0.0.1:5432`.
3. `pnpm --filter @mnemo/server db:seed` (or `db:init`): the agent token is printed once
   (`MNEMO_TOKEN`, for Claude Code).
4. Web app: `cp apps/web/.env.example apps/web/.env.local`, then `VITE_DATA_SOURCE=http`.
5. `pnpm dev`: UI on <http://localhost:5173> (“Connexion de dev” with `brice`, thanks to
   `MNEMO_AUTH_DEV_LOGIN=1` in `.env`), API and MCP on `:8787`.

The `server` container and `pnpm dev` use the same port (8787): stop one before starting the other
(`docker compose stop server web`).

## Configuration

`*.env.local` files are ignored by git. Copy the `.env.example` files to start from the defaults.

### Docker Compose: `.env` at the root

Copied from `.env.example`, ignored by git. Read by `docker compose`, and by the server scripts run
from the host (`pnpm dev`, `db:*`).

| Variable               | Default              | Role                                                                           |
| ---------------------- | -------------------- | ------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`    | (required)           | Postgres password. No URL special characters (`openssl rand -hex 24`).         |
| `POSTGRES_USER`        | `mnemo`              | Postgres user.                                                                 |
| `POSTGRES_DB`          | `mnemo`              | Postgres database.                                                             |
| `POSTGRES_PORT`        | `5432`               | Port published on the host's `127.0.0.1`.                                      |
| `DATABASE_URL`         | (required)           | Database as seen from the host (`…@127.0.0.1:5432/…`), for the `pnpm` scripts. |
| `MNEMO_WEB_PORT`       | `8080`               | Port of the containerized UI (and origin allowed by the server).               |
| `MNEMO_WORKSPACE_NAME` | `Espace AlloVoisins` | Space name displayed in the UI.                                                |

### Server: `apps/server/.env.local`

> Outside a container, the server reads the root `.env` then `apps/server/.env.local` (which takes
> precedence). In the container, `docker-compose.yml` provides these variables.

| Variable                                               | Default                 | Role                                                                                                                                                            |
| ------------------------------------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | (required)              | Postgres database (`postgres://user:password@host:port/database`).                                                                                              |
| `MNEMO_HOST`                                           | `127.0.0.1`             | Listening interface (local only by default).                                                                                                                    |
| `MNEMO_PORT`                                           | `8787`                  | HTTP port.                                                                                                                                                      |
| `MNEMO_WEB_ORIGIN`                                     | `http://localhost:5173` | Only origin allowed by CORS on `/api`. `https://` required outside the local machine. Link of Teams cards.                                                      |
| `MNEMO_WORKSPACE_NAME`                                 | `Espace AlloVoisins`    | Space name displayed in the UI.                                                                                                                                 |
| `MNEMO_ALLOWED_HOSTS`                                  | web app host            | Hosts accepted in the `Host` header on `/api` and `/mcp` (DNS rebinding). Locally: loopback names.                                                              |
| `MNEMO_GITHUB_CLIENT_ID`, `MNEMO_GITHUB_CLIENT_SECRET` | (none)                  | GitHub App for UI sign-in. Together with `MNEMO_GITHUB_ORG` and `MNEMO_ENCRYPTION_KEY`.                                                                         |
| `MNEMO_GITHUB_ORG`                                     | (none)                  | Org the user must be an active member of (e.g. `AlloVoisins`).                                                                                                  |
| `MNEMO_GITHUB_TEAM`                                    | (none)                  | Slug of a team of the org to restrict access to (optional).                                                                                                     |
| `MNEMO_GITHUB_LINKS`                                   | (empty)                 | Existing accounts to link on first sign-in: `brice=allobrice,…` (id=GitHub login).                                                                              |
| `MNEMO_ENCRYPTION_KEY`                                 | (none)                  | AES-256 key for stored GitHub refresh tokens and Teams webhooks (`openssl rand -base64 32`), kept out of the database and backups. No Teams webhook without it. |
| `MNEMO_AUTH_DEV_LOGIN`                                 | (empty)                 | `1`: dev sign-in without GitHub (`POST /api/auth/dev-login`), refused unless the front is plain-http loopback.                                                  |
| `MNEMO_ENCRYPTION_KEY_PREVIOUS`                        | (none)                  | Rotation: previous keys (base64, comma-separated), read-only while re-encrypting.                                                                               |
| `…_FILE`                                               | (none)                  | Secret read from a file: `MNEMO_GITHUB_CLIENT_SECRET`, `MNEMO_ENCRYPTION_KEY(_PREVIOUS)`.                                                                       |
| `MNEMO_DATABASE_PASSWORD_FILE`                         | (none)                  | `DATABASE_URL` password read from a file (the URL then carries none).                                                                                           |

### Web: `apps/web/.env.local`

| Variable           | Default                 | Role                                                                            |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------- |
| `VITE_DATA_SOURCE` | `memory`                | `memory` (fixtures, `?mock=*`) or `http` (server API through the `/api` proxy). |
| `VITE_MCP_URL`     | (placeholder `[HÔTE]`)  | MCP server URL shown in “Utiliser dans Claude Code”.                            |
| `MNEMO_API_TARGET` | `http://127.0.0.1:8787` | Target of the `/api` proxy.                                                     |

Vite only reads these variables at startup: restart `pnpm dev` after a change.

### Claude Code and plugin: shell variables

| Variable          | Default                 | Role                                                                               |
| ----------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| `MNEMO_TOKEN`     | (none)                  | API token sent as `Authorization: Bearer` by the MCP server and the hooks.         |
| `MNEMO_URL`       | `http://127.0.0.1:8787` | Server URL, without `/mcp`.                                                        |
| `MNEMO_FAIL_MODE` | `open`                  | Server unreachable during a write: `open` warns without blocking, `closed` blocks. |
| `MNEMO_REPO`      | (derived from git)      | Session repo `org/name`; otherwise `git remote get-url origin`.                    |

## Connecting Claude Code

Create an agent token in the UI, **Connexion MCP** page (“Mes jetons d'agent”: name, lifetime, shown
only once, revocable at any time). Locally, `db:token` issues one too. Then export it in the shell
that starts Claude Code (e.g. `~/.zshrc`), never in a versioned file:

```sh
export MNEMO_TOKEN=mnemo_…
```

Why an environment variable: the MCP configuration (the plugin's as well as a `.mcp.json`) does not
hold the token, only `Bearer ${MNEMO_TOKEN}`, which Claude Code replaces at startup with the
variable's value. The token is thus written in no configuration file, and changing it only means
editing that line. Claude Code inherits the variables of the terminal that starts it, and a
terminal reads `~/.zshrc` (or `~/.bashrc` under bash) only when it opens: after adding the line,
open a **new terminal** (or `source ~/.zshrc`), check with `echo ${MNEMO_TOKEN:0:6}` (prints
`mnemo_`), then start `claude` from that terminal. A session started before does not have the
token: the server answers 401 (see [Troubleshooting](#troubleshooting)).

You connect **once and for all**: Claude Code reloads its MCP configuration on every start. There
are three ways to declare it:

| Method                           | Scope                            | Token                                     | Provides                        |
| -------------------------------- | -------------------------------- | ----------------------------------------- | ------------------------------- |
| **`mnemo` plugin** (recommended) | every session, every repo        | read from the environment, never written  | MCP, `/mnemo:*` commands, hooks |
| Project `.mcp.json`              | one repo (copy it into each one) | read from the environment, never written  | MCP only                        |
| `claude mcp add --scope user`    | every session, every repo        | written in clear text to `~/.claude.json` | MCP only                        |

**Recommendation: the plugin** (see [Workspaces (plugin)](#workspaces-plugin)). A single install,
nothing to redo when the token changes, and the whole surface at once. A `.mcp.json` remains useful
for a shared repo where the team wants MCP without installing the plugin. Do not combine two
methods: the server would be declared twice.

On each use, whatever the method, all that remains is:

1. the server running on `:8787` (`docker compose up -d`, or `pnpm dev`);
2. `MNEMO_TOKEN` exported (one line in `~/.zshrc` is enough);
3. if the server starts after Claude Code: `/mcp`, then reconnect `mnemo` (or restart
   `claude`).

### Reading contexts (MCP only)

Option 1, a project `.mcp.json`, where Claude Code expands `${VAR}` at runtime (the token is written
nowhere):

```json
{
  "mcpServers": {
    "mnemo": {
      "type": "http",
      "url": "${MNEMO_URL:-http://127.0.0.1:8787}/mcp",
      "headers": { "Authorization": "Bearer ${MNEMO_TOKEN}" }
    }
  }
}
```

Option 2, the command below. Beware: the shell expands the variable, so the token is written in clear
text to `~/.claude.json`.

```sh
claude mcp add --transport http --scope user mnemo http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer $MNEMO_TOKEN"
```

MCP surface:

- resources `context://{slug}` and `context://{slug}@{version}`;
- tools `search_contexts` and `get_context`;
- tools `workspace_*` and `propose_context`;
- resource `workspace://{slug}`;
- tools `mission_create`, `mission_list`, `mission_take`, `mission_freshness`, `mission_complete`,
  `mission_drop` and `mission_release`;
- MCP prompts: contexts published as a “modèle réutilisable” (reusable template,
  `/mcp__mnemo__<slug>`).

Details, and testing with MCP Inspector, are in [`apps/server/README.md`](apps/server/README.md)
(in French).

### Workspaces (plugin)

In Claude Code:

```text
/plugin marketplace add allobrice/context-hub
/plugin install mnemo@mnemo
```

The plugin tracks the repository's `main` branch (update: `/plugin marketplace update mnemo`,
then `/plugin`). To develop the plugin: `claude --plugin-dir packages/claude-plugin` (see
[its README](packages/claude-plugin/README.md), in French).

The plugin declares the MCP server itself: remove any manual entry (`claude mcp remove mnemo`).
Then:

```text
/mnemo:new "Auth migration" web-1     # creates a workspace and joins it
/mnemo:join auth-migration api-1      # from another session
/mnemo:status
/mnemo:leave
```

Missions and multi-platform features:

```text
/mnemo:missions                       # mission queue of the current repo
/mnemo:take perf-lcp-carrousel        # take a mission (consent asked before acting)
/mnemo:next perf                      # take the next ready mission tagged “perf”
"split the Verified badge feature for the API, web and iOS"   # parent session: batch to validate
/mnemo:worker badge-verifie web       # in the web repo, once the batch is validated in the UI
/mnemo:worker stop
```

Installation, hooks, worker mode and limitations:
[`packages/claude-plugin/README.md`](packages/claude-plugin/README.md).
Real multi-session test scenario:
[`packages/claude-plugin/TESTING.md`](packages/claude-plugin/TESTING.md).

## Best practices: what belongs in a context

A context is what a **future session will read again**: it must stay true beyond today. Typical
example: a session that has just analysed a repo's performance.

| Where to put it                                           | What                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Context** (`project` scope)                             | Lasting conclusions (budgets, hotspots and their cause), resulting rules ("lists over 100 items are virtualised"), decisions and rejected options with the reason |
| Repo file, ticket or PR                                   | The full report with today's measurements: a dated snapshot that goes stale fast and clutters search                                                              |
| Ticket, or a **workspace** if several sessions fix things | The task list: the log coordinates, claims keep two sessions from editing the same files                                                                          |

When the conclusions change, publish a **new version**: the previous one stays readable
(`context://{slug}@{version}`).

At the end of the session, ask for instance: "distil the lasting conclusions into a context and
propose it with `propose_context`". The tool creates a **personal draft**, never published: review it
in the UI, switch the scope to `project` if needed, then publish (the secret scan runs at that point).

## Database

Postgres 18 through Drizzle (`drizzle-orm/node-postgres`), in the `db` service of `docker compose`
(named volume `mnemo_pgdata`, `C.UTF-8` collation, port published on `127.0.0.1:5432`).

| Command (prefix `pnpm --filter @mnemo/server`) | Role                                                                                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db:init`                                      | Migrates then prepares an **empty** database and prints a token. Refuses a database that already holds data.                                                            |
| `db:seed`                                      | Migrates then loads the mockup demo data and prints a token. Empty database only.                                                                                       |
| `db:token`                                     | Issues a **new** token for a user of an existing database (`--user`, default `brice`; `--label`; `--expires 90d` or `never`, default `never`). Other tokens stay valid. |
| `db:migrate`                                   | Applies migrations (`apps/server/drizzle/`).                                                                                                                            |
| `db:generate`                                  | Generates a migration after a Drizzle schema change.                                                                                                                    |
| `db:import-sqlite`                             | Imports a Mnémosyne SQLite database (see [Migrating from SQLite](#migrating-from-sqlite)).                                                                              |

- These scripts target `DATABASE_URL` (the root `.env`). Inside the server container:
  `docker compose exec server node --import tsx src/infrastructure/db/cli/<init|seed|token|migrate>.ts`.
- The server applies migrations at startup.
- An hourly job closes workspaces inactive for 30 days and purges expired claims.
- **Start from scratch**: `docker compose down -v` (deletes the volume, and therefore **all** the
  data), `docker compose up -d`, then `db:init` or `db:seed`, and copy the new token into
  `MNEMO_TOKEN`.
- **Back up**: `MNEMO_BACKUP_DIR=~/mnemo-backups deploy/backup/backup.sh` (verified dump,
  rotation); restore and scheduling: [`docs/deploiement.md`](docs/deploiement.md) (French).

## Migrating from SQLite

To bring over a SQLite database from before the switch (`apps/server/data/context-hub.db`, its name before the rename to Mnémosyne): contexts,
versions, drafts, tags, collections, workspaces, missions, tokens and MCP reads. Existing tokens and
the Claude Code configuration keep working.

What `db:import-sqlite` guarantees:

- the SQLite file is **never modified**: it is opened read-only, just long enough to make a
  **timestamped backup** (SQLite `backup()` API, which includes the WAL journal), whose path is
  printed; everything is read from that backup;
- the source is checked (integrity, foreign keys, tables and columns identical to the schema);
- the import is **a single** Postgres **transaction**. It refuses a non-empty database, unless
  `--force` (which empties it in the same transaction);
- before the COMMIT, every table is **verified**: same row count and same sha-256 fingerprint (rows
  sorted by primary key, normalized values). The report is printed table by table; at the slightest
  difference, everything is rolled back;
- `--dry-run` does everything, verification included, then rolls back;
- the fingerprint of the source file is computed again at the end: it has not changed.

Step by step, from the repository root:

```sh
# 0. Stop `pnpm dev` (SQLite server): the database must not change during the import.
cp .env.example .env                     # POSTGRES_PASSWORD, and the same in DATABASE_URL
sha256sum apps/server/data/context-hub.db   # fingerprint before (optional)

# 1. Postgres and server (migrated, empty database)
docker compose up -d

# 2. Rehearsal: check everything without writing anything
pnpm --filter @mnemo/server db:import-sqlite -- --from apps/server/data/context-hub.db --dry-run

# 3. Real import (same command, without --dry-run): a 100 % identical report is expected
pnpm --filter @mnemo/server db:import-sqlite -- --from apps/server/data/context-hub.db

# 4. Check with the existing token (expect 200)
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $MNEMO_TOKEN" \
  http://127.0.0.1:8787/api/workspaces
```

Then: `docker compose up -d web` and sign in to the UI (<http://127.0.0.1:8080>). In Claude Code, `/mcp` must show `mnemo` connected (same URL
`http://127.0.0.1:8787/mcp`, same `MNEMO_TOKEN`).

Relative paths are resolved from the folder where the command is run. `--backup-dir <dossier>`
chooses where to write the backup (default: next to the database). The tool runs on the host (the
native `better-sqlite3` module is not in the image), against the Postgres published on
`127.0.0.1:5432`.

**Rollback**: the SQLite file is intact. `docker compose down`, go back to the commit before the
switch (`git checkout <commit>`), `pnpm install`, then `pnpm dev`: the SQLite server starts again on
the same database.

## Commands

At the root:

| Command                | Role                                                                       |
| ---------------------- | -------------------------------------------------------------------------- |
| `pnpm install`         | Dependencies of the whole monorepo.                                        |
| `pnpm dev`             | Server (`:8787`) and web app (`:5173`) in parallel, with reload.           |
| `docker compose up -d` | Postgres, server (`:8787`) and UI (`:8080`) in containers.                 |
| `pnpm build`           | Builds every package (the web app runs its typecheck before `vite build`). |
| `pnpm -r typecheck`    | `tsc` for every package.                                                   |
| `pnpm -r lint`         | ESLint, zero warnings tolerated.                                           |
| `pnpm -r test`         | Vitest for every package, one package at a time.                           |
| `pnpm format`          | Prettier on the whole repo (`pnpm format:check` in CI).                    |

Per package (`pnpm --filter @mnemo/<package> <script>`):

| Package         | Useful scripts                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| `web`           | `dev`, `build`, `preview`, `test`, `test:watch`, `test:contract`, `api:generate` (regenerates OpenAPI types)    |
| `server`        | `dev`, `start`, `test`, `test:watch`, `db:*`, `db:import-sqlite`, `openapi:export` (regenerates `openapi.json`) |
| `domain`        | `test`, `test:watch`, `typecheck`, `lint`                                                                       |
| `claude-plugin` | `test`, `typecheck` (`tsc --checkJs`), `lint`; validation: `claude plugin validate packages/claude-plugin`      |

**After an API change**: `pnpm --filter @mnemo/server openapi:export`, then
`pnpm --filter @mnemo/web api:generate`. An architecture test fails if the generated types are
out of date.

## Quality and tests

Every task ends with the gate:

```sh
pnpm -r typecheck && pnpm -r lint && pnpm -r test
```

| Test type         | Where                                 | What it checks                                                                                              |
| ----------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Domain unit tests | `packages/domain/src/**/*.test.ts`    | Pure rules: scan, versions, claim overlap (checked exhaustively), digest…                                   |
| Server            | `apps/server/src/**/*.test.ts`        | Use cases, REST routes, MCP surface (real MCP client), migrations, on PGlite (in-process Postgres).         |
| Concurrency       | `apps/server/…/*.concurrency.test.ts` | Concurrent Postgres transactions (worker threads, one connection each): log, claims, missions, publication. |
| SQLite import     | `apps/server/…/*.postgres.test.ts`    | Lossless import of a demo SQLite database, verification and rollback.                                       |
| UI                | `apps/web/src/**/*.test.tsx`          | Screens and mockup states with Testing Library (jsdom, `TZ=Europe/Paris`).                                  |
| HTTP contract     | `apps/web/tests/contract`             | In-memory and HTTP repositories honor the same contract, against a real server (Postgres).                  |
| Architecture      | `*/tests/architecture`                | Dependencies between packages and layers, hard-coded colors, up-to-date OpenAPI types.                      |
| Plugin            | `packages/claude-plugin/tests`        | Handlers, `hook.mjs` run as a process, no dependencies.                                                     |

GitHub Actions CI (`.github/workflows/ci.yml`) runs on every PR and every push to `main`:

- `format:check`;
- lint;
- typecheck;
- build;
- the tests (Docker required: Testcontainers starts Postgres 18);
- building the Docker images.

## Security

- **Tokens**: 256 random bits, `mnemo_` prefix. Only their sha-256 hash is stored. Every route
  requires authentication (Bearer token or the UI's session cookie), except `/api/health` and
  sign-in.
- **Human or agent**: an API token belongs to a Claude Code session. It cannot perform human actions
  (validate or create a ready mission, write a context, the taxonomy, manage a workspace): 403
  `HUMAN_CHANNEL_REQUIRED`. They require the signed-in UI.
- **Content is untrusted data**, everywhere. Markdown is rendered sanitized (`rehype-sanitize`). The
  MCP server presents contexts and log entries as attributed data, never as instructions.
- **Secrets**:
  - scanned while editing;
  - **rescanned by the server** on publication (rejected with 422);
  - in workspaces, secrets are replaced by `[secret masqué]` (secret masked) before storage.
- **`Host` validated on `/api` and `/mcp`** (DNS rebinding), `Origin` on `/mcp`. An MCP session is
  bound to the user who opened it.
- **Network**: listens on `127.0.0.1` by default; in containers, ports are published on `127.0.0.1`
  only. Deployed: HTTPS required, strict CSP, only the front proxy published (see
  [`docs/deploiement.md`](docs/deploiement.md), in French). CORS limited to the web app's origin. The UI authenticates with a session cookie (GitHub or
  dev login): no proxy injects a token.
- **Logs**: never any context content, entry body, request body or token.

## Troubleshooting

**The UI keeps sending you back to the sign-in screen**

The server refuses the session. Possible causes: expired session (8 h of inactivity, 7 days at most),
disabled account (left the GitHub org), or recreated database (sessions live in the database). Sign in
again. If the screen offers no sign-in method, the server has none: set `MNEMO_AUTH_DEV_LOGIN=1`
(local) or the `MNEMO_GITHUB_*` variables, then restart the server. The dev login refuses an id
missing from the database (“Compte inconnu”).

**GitHub sign-in refused: "not an active member of the organization"**

The server log gives GitHub's answer (`auth.login_refused`, `detail` field). `org_http_404` or
`org_http_403`: the GitHub App is not installed on the `MNEMO_GITHUB_ORG` organization, or
lacks the **Members (read)** permission there; after adding a permission, the organization must
accept it (installation page, "Review request"). Being an owner is not enough: GitHub only answers
the App's token where it is installed. `org_state_pending`: invitation not accepted yet.
`team_http_404`: not in the `MNEMO_GITHUB_TEAM` team.

**401 on `/mcp` or in the plugin**

Most common cause: the Claude Code session was started from a terminal without `MNEMO_TOKEN`
(`echo ${MNEMO_TOKEN:0:6}` prints nothing). Open a new terminal, then restart `claude`.

Otherwise, the `MNEMO_TOKEN` token does not exist in the server's database (recreated database, changed
`DATABASE_URL`), or it is expired or revoked. Issue a new one, without losing any data:

```sh
pnpm --filter @mnemo/server db:token   # prints the new token only once
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <token>" \
  http://127.0.0.1:8787/api/workspaces      # expect 200
```

The command must target the same database as the server (`DATABASE_URL`).

**403 `FORBIDDEN_ORIGIN` on a change in the containerized UI**

The UI was opened on `http://localhost:8080`: open <http://127.0.0.1:8080>, the allowed origin
(`MNEMO_WEB_ORIGIN`).

**The server does not start: `DATABASE_URL` missing or Postgres unreachable**

`docker compose ps` must show `db` healthy. Outside a container, `DATABASE_URL` comes from the root
`.env` (or from `apps/server/.env.local`) and targets `127.0.0.1:5432`.

**The `mnemo` MCP server does not show up or fails in Claude Code**

- Check that the server is running: `curl http://127.0.0.1:8787/api/health`.
- Check that `MNEMO_TOKEN` is **exported** in the shell that started Claude Code.
- `/mcp` in Claude Code shows the connection status.
- A server declared in `.mcp.json` must be approved (`claude mcp reset-project-choices` to undo a
  refusal).

**Port already in use (`EADDRINUSE` on 8787 or 5173)**

An old server is still running, or the `server` container already holds 8787 during `pnpm dev`
(`docker compose stop server web`). `ss -ltnp | grep -E '8787|5173'` gives the PID of a local
process. Otherwise, change `MNEMO_PORT`, and update `MNEMO_API_TARGET` and
`VITE_MCP_URL` accordingly.

**`pnpm install` refuses a build script**

Only `better-sqlite3` (SQLite import tool) and `esbuild` are allowed (`allowBuilds` in
`pnpm-workspace.yaml`). If `better-sqlite3` fails to load, the Node version does not match its
binary: `nvm use` or Volta, then `pnpm install`.

**API type errors in the web app**

Regenerate the contract: `openapi:export` on the server, then `api:generate` on the web app.

## Repository layout

```
context-hub/
├── apps/
│   ├── web/                    # React UI (Vite); Dockerfile + Caddyfile (UI image)
│   │   ├── src/application/    #   ports (repository interfaces) and use cases
│   │   ├── src/infrastructure/ #   in-memory (fixtures, ?mock=) and http (openapi-fetch, generated types)
│   │   ├── src/ui/             #   app (routes, layout), components, features/*, styles (tokens, themes)
│   │   └── tests/              #   architecture and HTTP contract
│   └── server/                 # Hono server
│       ├── src/application/    #   use cases (contexts, taxonomy, workspaces, auth, MCP)
│       ├── src/infrastructure/ #   db (Drizzle, stores, seed, CLI), config, events, logging
│       ├── src/interfaces/     #   http (REST routes + OpenAPI) and mcp (resources and tools)
│       ├── drizzle/            #   SQL migrations (Postgres)
│       ├── Dockerfile          #   server image
│       └── openapi.json        #   API contract (committed)
├── packages/
│   ├── domain/                 # @mnemo/domain: types, zod schemas, pure rules, fixtures
│   └── claude-plugin/          # Claude Code plugin (commands, hooks, scripts, skills)
├── design/                       # design kits: ui-v1, brand, ux-refonte (read-only)
├── .claude-plugin/             # local plugin marketplace
├── .github/workflows/ci.yml    # CI
├── docker-compose.yml          # Postgres, server and UI (ports on 127.0.0.1)
├── .env.example                # compose and script variables (copy to .env)
├── CLAUDE.md                   # monorepo rules (for agents and humans)
└── ROADMAP.md                  # out of scope for v1
```

## Documentation and limitations

All the documents below are in French.

| Document                                                               | Content                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [`design/ui-v1/SPEC.md`](design/ui-v1/SPEC.md)                         | **Source of truth**: domain, design system, screens, Workspaces. |
| [`apps/server/README.md`](apps/server/README.md)                       | Server: MCP surface, connecting Claude Code, MCP Inspector.      |
| [`packages/claude-plugin/README.md`](packages/claude-plugin/README.md) | Plugin: installation, session identity, hooks, limitations.      |
| [`CLAUDE.md`](CLAUDE.md), `apps/*/CLAUDE.md`                           | Coding conventions, dependency rules, prohibitions.              |
| [`docs/deploiement.md`](docs/deploiement.md)                           | VPS deployment: TLS, GitHub App, production compose (French).    |
| [`ROADMAP.md`](ROADMAP.md)                                             | Out of scope for v1 and accepted residual risks.                 |

Main v1 limitations:

- **Authentication**: Bearer tokens for Claude Code sessions (no MCP OAuth); session cookie for the
  UI (GitHub App of the org, or dev login).
- **A single server instance** (lock taken at startup) and a single team.
- **Deployment**: production compose, TLS, verified backups, file-based secrets and rotation
  ([`docs/deploiement.md`](docs/deploiement.md)); off-site backup copy still to be wired (see
  `ROADMAP.md`).
- **Live UI updates** (SSE): every change makes all subscribers refetch, with no scope filtering;
  presence (last seen, claim deadlines) is refetched every 30 s (see `ROADMAP.md`).
- **Plugin**: a write through Bash (`sed -i`, `>`) is not blocked.
- **Missions**: the UI and the sessions present the same kind of token; “validated by a human” is a
  rule of conduct for the skills and a server-side filter, not a security boundary (see “Portée des
  jetons”, token scope, in `ROADMAP.md`).
