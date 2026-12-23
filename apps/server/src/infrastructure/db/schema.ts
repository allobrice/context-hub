/**
 * Schéma Drizzle de Mnémosyne (Postgres).
 *
 * Volontairement proche du schéma SQLite d'origine (import sans transformation) : dates en ISO 8601
 * UTC dans du `text` (`Date#toISOString()`, triables lexicographiquement sous la collation `C`),
 * JSON sérialisé en `text`, booléens en `boolean`. Le SQL propre au moteur (plein texte, triggers
 * d'immuabilité) vit dans les migrations custom et dans `search/PgSearchIndex.ts`.
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core'

import { SCOPE_KINDS } from '@mnemo/domain/context/types.ts'
import { MISSION_EVENT_TYPES, MISSION_STATUSES, PRIORITIES } from '@mnemo/domain/missions/types.ts'
import { SYSTEM_SOURCES } from '@mnemo/domain/workspaces/types.ts'

import { API_TOKEN_SCOPES } from '../../application/auth/apiToken.ts'

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Identifiant numérique GitHub (stable, contrairement au login) ; null tant que jamais connecté. */
  githubId: bigint('github_id', { mode: 'number' }).unique(),
  githubLogin: text('github_login'),
  /** Refresh token GitHub chiffré (AES-256-GCM) ; jamais en clair. */
  githubRefreshTokenEnc: text('github_refresh_token_enc'),
  /** Dernière vérification de l'appartenance à l'org GitHub. */
  membershipCheckedAt: text('membership_checked_at'),
  /** Utilisateur désactivé : ses sessions et ses jetons sont refusés. */
  disabledAt: text('disabled_at'),
  /** Propriétaires de repos vérifiables (installations de la GitHub App), JSON `string[]`. */
  repoOwners: text('repo_owners').notNull().default('[]'),
  /** Dernière lecture des repos accessibles (`user_repos`) ; null : jamais lue. */
  reposCheckedAt: text('repos_checked_at'),
})

/**
 * Repos GitHub accessibles à un utilisateur (`owner/name` en minuscules), d'après la GitHub App :
 * filtre la visibilité des objets rattachés à un repo. Remplacés en bloc à chaque lecture.
 */
export const userRepos = pgTable(
  'user_repos',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    repo: text('repo').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.repo] })],
)

/** Jetons d'API : seul le hash sha-256 est stocké, jamais le jeton. */
export const apiTokens = pgTable(
  'api_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    /** Identifiant public (lister, révoquer) : le hash n'est jamais exposé. */
    id: text('id')
      .notNull()
      .unique()
      .default(sql`gen_random_uuid()::text`),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    label: text('label').notNull(),
    scope: text('scope', { enum: API_TOKEN_SCOPES }).notNull().default('agent'),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at'),
    /** null : sans expiration. */
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('api_tokens_user_idx').on(table.userId),
    check('api_tokens_scope_check', sql`${table.scope} IN ('agent')`),
  ],
)

/**
 * Sessions de l'UI (cookie) : seul le sha-256 de l'identifiant du cookie est stocké. Expiration
 * glissante (`idle_expires_at`) bornée par `absolute_expires_at`.
 */
export const uiSessions = pgTable(
  'ui_sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Jeton anti-CSRF renvoyé par `/api/auth/me` et exigé en en-tête sur les mutations. */
    csrfToken: text('csrf_token').notNull(),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    idleExpiresAt: text('idle_expires_at').notNull(),
    absoluteExpiresAt: text('absolute_expires_at').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
  },
  (table) => [index('ui_sessions_user_idx').on(table.userId)],
)

export const collections = pgTable('collections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  /** « Sans collection » : ni renommable, ni supprimable. */
  system: boolean('system').notNull().default(false),
  /** Ordre d'affichage (la collection système reste en dernier). */
  position: integer('position').notNull(),
})

export const contexts = pgTable(
  'contexts',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    /** Clé de tri du titre (sans casse ni accents), calculée par le domaine. */
    titleSortKey: text('title_sort_key').notNull(),
    description: text('description').notNull(),
    /** null = « Sans collection ». */
    collectionId: text('collection_id').references(() => collections.id),
    scopeKind: text('scope_kind', { enum: SCOPE_KINDS }).notNull(),
    /** Propriétaire (personal), repo (project) ou équipe (team). */
    scopeValue: text('scope_value').notNull(),
    /** Modèle réutilisable à publier comme prompt MCP (brouillon compris). */
    exposeAsPrompt: boolean('expose_as_prompt').notNull().default(false),
    status: text('status', { enum: ['draft', 'published', 'archived'] }).notNull(),
    /** Numéro de la version lue par les sessions MCP, null si jamais publié. */
    publishedVersion: integer('published_version'),
    // Métadonnées PUBLIÉES, écrites seulement à la publication (après le scan) : c'est tout ce que
    // voit MCP. Les colonnes ci-dessus sont les métadonnées courantes (brouillon compris) de l'UI.
    publishedTitle: text('published_title'),
    publishedDescription: text('published_description'),
    publishedCollectionId: text('published_collection_id').references(() => collections.id),
    publishedScopeKind: text('published_scope_kind', { enum: SCOPE_KINDS }),
    publishedScopeValue: text('published_scope_value'),
    /** Tags publiés, en JSON (`string[]`). */
    publishedTags: text('published_tags').notNull().default('[]'),
    /** Exposé comme prompt MCP : seule valeur lue par `prompts/list` (SPEC §8.5). */
    publishedExposeAsPrompt: boolean('published_expose_as_prompt').notNull().default(false),
    authorId: text('author_id')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('contexts_status_idx').on(table.status),
    index('contexts_updated_idx').on(table.updatedAt),
    index('contexts_scope_idx').on(table.scopeKind, table.scopeValue),
    index('contexts_collection_idx').on(table.collectionId),
    index('contexts_published_scope_idx').on(table.publishedScopeKind, table.publishedScopeValue),
  ],
)

/** Versions publiées. IMMUABLES : jamais d'UPDATE ni de DELETE (triggers + aucune méthode d'écriture hors insert). */
export const contextVersions = pgTable(
  'context_versions',
  {
    contextId: text('context_id')
      .notNull()
      .references(() => contexts.id),
    number: integer('number').notNull(),
    content: text('content').notNull(),
    note: text('note').notNull(),
    authorId: text('author_id')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    tokenEstimate: integer('token_estimate').notNull(),
    /** Faux positifs du scan déclarés à la publication (JSON `FalsePositive[]`), pour relecture. */
    falsePositives: text('false_positives').notNull().default('[]'),
  },
  (table) => [primaryKey({ columns: [table.contextId, table.number] })],
)

/** Brouillon en cours au-dessus de la version publiée : un seul par contexte. */
export const contextDrafts = pgTable('context_drafts', {
  contextId: text('context_id')
    .primaryKey()
    .references(() => contexts.id),
  /** Version publiée sur laquelle le brouillon a été commencé (null si jamais publié). */
  baseVersion: integer('base_version'),
  number: integer('number').notNull(),
  content: text('content').notNull(),
  note: text('note').notNull(),
  authorId: text('author_id')
    .notNull()
    .references(() => users.id),
  updatedAt: text('updated_at').notNull(),
  tokenEstimate: integer('token_estimate').notNull(),
})

/** Registre des tags : un tag existe indépendamment des contextes. */
export const tags = pgTable('tags', {
  name: text('name').primaryKey(),
  lastUsedAt: text('last_used_at'),
})

export const contextTags = pgTable(
  'context_tags',
  {
    contextId: text('context_id')
      .notNull()
      .references(() => contexts.id),
    tagName: text('tag_name')
      .notNull()
      .references(() => tags.name),
    /** Ordre des tags du contexte, tel que saisi. */
    position: integer('position').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.contextId, table.tagName] }),
    index('context_tags_tag_idx').on(table.tagName),
  ],
)

/** Lectures MCP (resource ou `get_context`) : alimente `mcpReads7d`. */
export const mcpReads = pgTable(
  'mcp_reads',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    contextId: text('context_id')
      .notNull()
      .references(() => contexts.id),
    version: integer('version').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    at: text('at').notNull(),
  },
  (table) => [index('mcp_reads_context_at_idx').on(table.contextId, table.at)],
)

// ── Workspaces (SPEC §7) ──────────────────────────────────────────────────────

/**
 * Workspaces. `next_seq` est le compteur des entrées : lu et incrémenté sous verrou de ligne
 * (`SELECT … FOR UPDATE`) à chaque insertion (jamais de `MAX(seq) + 1`), d'où des `seq` sans trou ni doublon.
 */
export const workspaces = pgTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    goal: text('goal').notNull(),
    status: text('status', { enum: ['open', 'closed'] }).notNull(),
    /** Repos du workspace, en JSON (`string[]`). */
    repos: text('repos').notNull().default('[]'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    lastActivityAt: text('last_activity_at').notNull(),
    closedAt: text('closed_at'),
    closedBy: text('closed_by').references(() => users.id),
    /** Prochain `seq` à attribuer (commence à 1). */
    nextSeq: integer('next_seq').notNull().default(1),
    /**
     * URL du webhook Workflows Teams des questions, CHIFFRÉE (`Cipher`, `MNEMO_ENCRYPTION_KEY`) : un
     * secret, jamais servi ni journalisé. null : pas de notification.
     */
    notifyWebhookEncrypted: text('notify_webhook_encrypted'),
  },
  (table) => [index('workspaces_status_activity_idx').on(table.status, table.lastActivityAt)],
)

/** Qui a accès à un workspace : son créateur et les invités. */
export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['creator', 'member'] }).notNull(),
    addedAt: text('added_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index('workspace_members_user_idx').on(table.userId),
  ],
)

/** Contextes liés à un workspace (inclus dans le résumé injecté aux sessions). */
export const workspaceLinkedContexts = pgTable(
  'workspace_linked_contexts',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    contextId: text('context_id')
      .notNull()
      .references(() => contexts.id),
    position: integer('position').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.contextId] })],
)

/**
 * Journal. Le corps est stocké APRÈS le scan : un secret n'est jamais écrit en base. Auteur : une
 * session (`author_user_id`, `author_session_label`, `author_repo`) ou le serveur (`system_source`).
 */
export const workspaceEntries = pgTable(
  'workspace_entries',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    seq: integer('seq').notNull(),
    kind: text('kind', {
      enum: ['note', 'decision', 'question', 'handoff', 'status', 'system'],
    }).notNull(),
    body: text('body').notNull(),
    /** Fichiers cités, en JSON (`string[]`). */
    files: text('files').notNull().default('[]'),
    authorUserId: text('author_user_id').references(() => users.id),
    authorSessionLabel: text('author_session_label'),
    authorRepo: text('author_repo'),
    systemSource: text('system_source', { enum: SYSTEM_SOURCES }),
    redactions: integer('redactions').notNull().default(0),
    suspicious: boolean('suspicious').notNull().default(false),
    /** `seq` de la question (même workspace) à laquelle l'entrée répond (SPEC-UX §3). */
    replyTo: integer('reply_to'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.seq] }),
    index('workspace_entries_kind_idx').on(table.workspaceId, table.kind),
    // Une réponse cite une entrée du MÊME workspace : la clé composite le garantit en base.
    foreignKey({
      name: 'workspace_entries_reply_to_fk',
      columns: [table.workspaceId, table.replyTo],
      foreignColumns: [table.workspaceId, table.seq],
    }),
    index('workspace_entries_reply_to_idx').on(table.workspaceId, table.replyTo),
  ],
)

/** Zones réservées. Un claim expiré n'est plus opposable ; il est purgé (avec une entrée système). */
export const workspaceClaims = pgTable(
  'workspace_claims',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    repo: text('repo').notNull(),
    area: text('area').notNull(),
    holderUserId: text('holder_user_id')
      .notNull()
      .references(() => users.id),
    holderSessionLabel: text('holder_session_label').notNull(),
    holderRepo: text('holder_repo'),
    acquiredAt: text('acquired_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    /** Durée de renouvellement par l'activité de la session. */
    ttlMinutes: integer('ttl_minutes').notNull(),
  },
  (table) => [
    index('workspace_claims_lookup_idx').on(table.workspaceId, table.repo, table.expiresAt),
    index('workspace_claims_holder_idx').on(
      table.workspaceId,
      table.holderUserId,
      table.holderSessionLabel,
    ),
    index('workspace_claims_expires_idx').on(table.expiresAt),
  ],
)

/** Sessions qui ont rejoint un workspace : une par (utilisateur, label). */
export const workspaceParticipants = pgTable(
  'workspace_participants',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    sessionLabel: text('session_label').notNull(),
    repo: text('repo'),
    joinedAt: text('joined_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    /** Prochain `seq` à lire. */
    cursor: integer('cursor').notNull().default(1),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId, table.sessionLabel] })],
)

// ── Missions (SPEC §8) ────────────────────────────────────────────────────────

/**
 * Missions. Les références de session (origine, fraîcheur, prise) sont stockées à plat (utilisateur,
 * label, repo) ; le nom de l'utilisateur est joint à la lecture. Les listes et le résultat sont du JSON.
 * Seul le hash du jeton de réservation est stocké.
 */
export const missions = pgTable(
  'missions',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    prompt: text('prompt').notNull(),
    priority: text('priority', { enum: PRIORITIES }).notNull(),
    status: text('status', { enum: MISSION_STATUSES }).notNull(),
    scopeKind: text('scope_kind', { enum: SCOPE_KINDS }).notNull(),
    scopeValue: text('scope_value').notNull(),
    originLabel: text('origin_label').notNull(),
    originBatchId: text('origin_batch_id'),
    originUserId: text('origin_user_id').references(() => users.id),
    originSessionLabel: text('origin_session_label'),
    originRepo: text('origin_repo'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    codeRefRepo: text('code_ref_repo').notNull(),
    codeRefCommit: text('code_ref_commit').notNull(),
    /** JSON `string[]`. */
    codeRefFiles: text('code_ref_files').notNull().default('[]'),
    freshnessCheckedAt: text('freshness_checked_at'),
    /** JSON `string[]`. */
    freshnessChangedFiles: text('freshness_changed_files'),
    freshnessUserId: text('freshness_user_id').references(() => users.id),
    freshnessSessionLabel: text('freshness_session_label'),
    freshnessRepo: text('freshness_repo'),
    /** JSON `string[]`. */
    linkedContextIds: text('linked_context_ids').notNull().default('[]'),
    workspaceId: text('workspace_id').references(() => workspaces.id),
    /** Instruction suspecte conservée (mission créée par un humain). */
    suspicious: boolean('suspicious').notNull().default(false),
    validationBy: text('validation_by').references(() => users.id),
    validationAt: text('validation_at'),
    claimUserId: text('claim_user_id').references(() => users.id),
    claimSessionLabel: text('claim_session_label'),
    claimRepo: text('claim_repo'),
    claimAcquiredAt: text('claim_acquired_at'),
    claimExpiresAt: text('claim_expires_at'),
    /** sha-256 du jeton de réservation renvoyé par `take` (jamais le jeton). */
    claimTokenHash: text('claim_token_hash'),
    /** JSON `MissionResult`. */
    result: text('result'),
    dropReason: text('drop_reason'),
    createdAt: text('created_at').notNull(),
    /** Entrée dans le lot courant après un changement de lot ; null : `created_at` en tient lieu. */
    batchedAt: text('batched_at'),
    expiresAt: text('expires_at').notNull(),
    closedAt: text('closed_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    /** File : prêtes, par priorité puis ancienneté. */
    index('missions_queue_idx').on(table.status, table.priority, table.createdAt),
    index('missions_expires_idx').on(table.status, table.expiresAt),
    index('missions_claim_expires_idx').on(table.claimExpiresAt),
    index('missions_holder_idx').on(table.claimUserId, table.claimSessionLabel),
    index('missions_batch_idx').on(table.originBatchId),
    index('missions_repo_idx').on(table.codeRefRepo),
    /** Missions d'un workspace (journal du workspace, lots rattachés). */
    index('missions_workspace_idx').on(table.workspaceId),
  ],
)

/**
 * Prérequis d'une mission : missions existantes de son lot et de sa portée, écrites à la création et
 * jamais modifiées ensuite. Une dépendante supprimée (rejet d'une mission à valider) emporte ses
 * lignes ; un prérequis, lui, ne se supprime pas tant qu'une mission en dépend (`RESTRICT`, et le
 * rejet est refusé avant par le domaine : `has-dependents`). `mission_dependencies_prerequisite_idx`
 * retrouve les dépendantes d'un prérequis (déblocage, rejet).
 */
export const missionDependencies = pgTable(
  'mission_dependencies',
  {
    missionId: text('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    prerequisiteId: text('prerequisite_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'restrict' }),
  },
  (table) => [
    primaryKey({ columns: [table.missionId, table.prerequisiteId] }),
    index('mission_dependencies_prerequisite_idx').on(table.prerequisiteId),
  ],
)

/** Tags d'une mission : texte libre validé, sans lien avec le registre de la bibliothèque. */
export const missionTags = pgTable(
  'mission_tags',
  {
    missionId: text('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    tag: text('tag').notNull(),
    /** Ordre des tags, tel que saisi. */
    position: integer('position').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.missionId, table.tag] }),
    index('mission_tags_tag_idx').on(table.tag, table.missionId),
  ],
)

/**
 * Journal du cycle de vie, APPEND-ONLY (triggers en défense en profondeur, migration custom). Sans clé
 * étrangère : l'événement de rejet survit à la suppression de la mission, d'où la copie du slug et
 * du titre. `id` ordonne deux événements de la même milliseconde.
 */
export const missionEvents = pgTable(
  'mission_events',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    missionId: text('mission_id').notNull(),
    missionSlug: text('mission_slug').notNull(),
    missionTitle: text('mission_title').notNull(),
    at: text('at').notNull(),
    type: text('type', { enum: MISSION_EVENT_TYPES }).notNull(),
    /** Session ou humain ; null pour le job. */
    actorUserId: text('actor_user_id'),
    /** Label de session ; null pour un humain ou le job. */
    actorSessionLabel: text('actor_session_label'),
    actorRepo: text('actor_repo'),
    /** `job` pour le job de maintenance. */
    actorSystem: text('actor_system', { enum: ['job'] }),
    detail: text('detail'),
  },
  (table) => [index('mission_events_mission_idx').on(table.missionId, table.id)],
)
