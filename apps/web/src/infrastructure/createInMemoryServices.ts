import type { AppConfig, AppServices } from '../application/services.ts'
import { demoClock } from './fixtures/clock.ts'
import { InMemoryContextRepository } from './in-memory/InMemoryContextRepository.ts'
import { createDemoState } from './in-memory/InMemoryStore.ts'
import { InMemoryTaxonomyRepository } from './in-memory/InMemoryTaxonomyRepository.ts'
import { InMemoryOverviewRepository } from './in-memory/InMemoryOverviewRepository.ts'
import { InMemoryMissionRepository } from './in-memory/InMemoryMissionRepository.ts'
import { InMemoryWorkspaceRepository } from './in-memory/InMemoryWorkspaceRepository.ts'
import { InMemorySessionRepository } from './in-memory/InMemorySessionRepository.ts'
import { InMemoryTokenRepository } from './in-memory/InMemoryTokenRepository.ts'
import { InMemoryLiveUpdates } from './live/InMemoryLiveUpdates.ts'
import { DEFAULT_SIMULATION, type SimulationOptions } from './in-memory/simulation.ts'
import { LocalDraftStorage } from './storage/LocalDraftStorage.ts'

/** Services in-memory : le flux temps réel est exposé concrètement (`emit`, `setConnected`). */
export type InMemoryAppServices = AppServices & { readonly live: InMemoryLiveUpdates }

/** Assemble les adapters in-memory sur un même état de démo. */
export function createInMemoryServices(
  simulation: Partial<SimulationOptions> = {},
  config: AppConfig = { mcpUrl: null },
): InMemoryAppServices {
  const options = { ...DEFAULT_SIMULATION, ...simulation }
  const state = createDemoState()
  return {
    contexts: new InMemoryContextRepository(state, options, demoClock),
    overview: new InMemoryOverviewRepository(state, options),
    workspaces: new InMemoryWorkspaceRepository(state, options, demoClock),
    missions: new InMemoryMissionRepository(state, options, demoClock),
    taxonomy: new InMemoryTaxonomyRepository(state, options, demoClock),
    session: new InMemorySessionRepository(options),
    tokens: new InMemoryTokenRepository(options, demoClock),
    drafts: new LocalDraftStorage(),
    clock: demoClock,
    live: new InMemoryLiveUpdates(),
    config,
  }
}
