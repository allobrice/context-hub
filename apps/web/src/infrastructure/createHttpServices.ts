import { systemClock } from '../application/ports/Clock.ts'
import type { AppConfig, AppServices } from '../application/services.ts'
import { createApiClient, type ApiClientOptions } from './http/apiClient.ts'
import { CsrfToken, csrfMiddleware } from './http/csrf.ts'
import { HttpSessionRepository } from './http/HttpSessionRepository.ts'
import { HttpTokenRepository } from './http/HttpTokenRepository.ts'
import { HttpContextRepository } from './http/HttpContextRepository.ts'
import { HttpTaxonomyRepository } from './http/HttpTaxonomyRepository.ts'
import { HttpMissionRepository } from './http/HttpMissionRepository.ts'
import { HttpWorkspaceRepository } from './http/HttpWorkspaceRepository.ts'
import { HttpOverviewRepository } from './http/HttpOverviewRepository.ts'
import { createSharedLiveUpdates } from './live/SharedLiveUpdates.ts'
import { LocalDraftStorage } from './storage/LocalDraftStorage.ts'

/**
 * Assemble les adapters HTTP sur l'API Context Hub. Authentification par la session cookie de l'UI
 * (HttpOnly, même origine : le navigateur l'envoie seul, flux `/api/events` compris) ; le jeton
 * anti-CSRF, lu sur `/api/auth/me`, est ajouté aux mutations.
 */
export function createHttpServices(api: ApiClientOptions, config: AppConfig): AppServices {
  const client = createApiClient(api)
  const csrf = new CsrfToken()
  client.use(csrfMiddleware(csrf))
  return {
    session: new HttpSessionRepository(client, api.baseUrl, csrf),
    tokens: new HttpTokenRepository(client),
    contexts: new HttpContextRepository(client),
    overview: new HttpOverviewRepository(client),
    workspaces: new HttpWorkspaceRepository(client),
    missions: new HttpMissionRepository(client),
    taxonomy: new HttpTaxonomyRepository(client),
    drafts: new LocalDraftStorage(),
    clock: systemClock,
    live: createSharedLiveUpdates({ url: `${api.baseUrl}/api/events` }),
    config,
  }
}
