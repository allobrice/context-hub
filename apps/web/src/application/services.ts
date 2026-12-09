import type { Clock } from './ports/Clock.ts'
import type { ContextRepository } from './ports/ContextRepository.ts'
import type { DraftStorage } from './ports/DraftStorage.ts'
import type { LiveUpdates } from './ports/LiveUpdates.ts'
import type { MissionRepository } from './ports/MissionRepository.ts'
import type { TaxonomyRepository } from './ports/TaxonomyRepository.ts'
import type { OverviewRepository } from './ports/OverviewRepository.ts'
import type { SessionRepository } from './ports/SessionRepository.ts'
import type { TokenRepository } from './ports/TokenRepository.ts'
import type { WorkspaceRepository } from './ports/WorkspaceRepository.ts'

/** Dépendances injectées dans l'UI par le point d'assemblage (src/main.tsx). */
export interface AppConfig {
  /** URL du serveur MCP (`VITE_MCP_URL`), ou null : placeholder `https://[HÔTE]/mcp`. */
  readonly mcpUrl: string | null
  /** Intervalle du polling de repli du journal, flux coupé (défaut 3 s ; plus court en test). */
  readonly workspacePollMs?: number
  /** Entrées lues par page `since` du journal (défaut 100). */
  readonly journalPageSize?: number
  /** Pages `since` lues au plus par passage du journal (défaut 10) ; réglable pour les tests. */
  readonly journalMaxPages?: number
}

export interface AppServices {
  /** Connexion de l'UI (session cookie en mode http). */
  readonly session: SessionRepository
  /** Jetons d'agent (sessions Claude Code) de l'utilisateur connecté. */
  readonly tokens: TokenRepository
  readonly contexts: ContextRepository
  readonly overview: OverviewRepository
  readonly workspaces: WorkspaceRepository
  readonly missions: MissionRepository
  readonly taxonomy: TaxonomyRepository
  readonly drafts: DraftStorage
  readonly clock: Clock
  /** Changements serveur en temps réel (invalidations des requêtes). */
  readonly live: LiveUpdates
  readonly config: AppConfig
}
