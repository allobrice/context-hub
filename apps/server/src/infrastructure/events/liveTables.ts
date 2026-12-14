/**
 * Tables dont un changement est notifié (canal Postgres `context_hub_changes`, triggers de la
 * migration `live_events`) et domaines que ce changement invalide côté UI. Chaque table de
 * `schema.ts` figure ici ou dans `UNWATCHED_TABLES` ; `tests/architecture/live-tables.test.ts` le vérifie.
 */
import type { LiveDomain } from '@mnemo/domain/live/events.ts'

/** Nom d'avant le renommage en Mnémosyne : fixé par la migration `0004`, qui ne change plus. */
export const LIVE_CHANNEL = 'context_hub_changes'

export const LIVE_TABLES: Readonly<Record<string, readonly LiveDomain[]>> = {
  contexts: ['contexts'],
  context_versions: ['contexts'],
  context_drafts: ['contexts'],
  context_tags: ['contexts'],
  tags: ['taxonomy', 'contexts'],
  collections: ['taxonomy', 'contexts'],
  workspaces: ['workspaces'],
  workspace_members: ['workspaces'],
  workspace_linked_contexts: ['workspaces'],
  workspace_claims: ['workspaces'],
  workspace_participants: ['workspaces'],
  workspace_entries: ['journal'],
  missions: ['missions'],
  mission_tags: ['missions'],
  mission_events: ['missions'],
  mission_dependencies: ['missions'],
}

/**
 * Signaux qui ne sont pas des tables : charge utile émise sur le même canal par un trigger dédié
 * (`0008_questions_live` : question posée ou réponse, un `INSERT` filtré par `WHEN`).
 */
export const LIVE_SIGNALS: Readonly<Record<string, readonly LiveDomain[]>> = {
  workspace_questions: ['questions'],
}

/** Sans effet visible dans l'UI : jamais notifiées (`context_search` est réécrite avec `contexts`). */
export const UNWATCHED_TABLES = [
  'users',
  'api_tokens',
  'ui_sessions',
  'user_repos',
  'mcp_reads',
  'context_search',
] as const
