// @vitest-environment node
/**
 * La suite de contrat, contre l'adapter HTTP branché sur un vrai serveur (processus enfant,
 * base Postgres seedée neuve par test), connecté comme le front (session cookie de la connexion de
 * dev). Mêmes scénarios que `inMemory.contract.test.ts`.
 */
import { afterAll, beforeAll } from 'vitest'

import { createHttpServices } from '../../src/infrastructure/createHttpServices.ts'
import { describeServicesContract } from '../../src/test/contract/servicesContract.ts'
import { createHttpMissionSessions } from './missionSessions.ts'
import {
  browserFetch,
  DEV_LOGIN_ENV,
  removeTemplate,
  seedTemplate,
  startServer,
  TEST_ENCRYPTION_KEY,
  type SeededTemplate,
} from './testServer.ts'

let template: SeededTemplate

beforeAll(async () => {
  template = await seedTemplate()
}, 30_000)

afterAll(() => removeTemplate(template))

describeServicesContract(
  'HTTP (serveur réel)',
  async () => {
    const server = await startServer(template, {
      ...DEV_LOGIN_ENV,
      MNEMO_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    })
    // L'UI agit en session cookie (actions humaines réservées à ce canal) ; les sessions Claude
    // Code (`sessions`) gardent le jeton d'agent.
    const services = createHttpServices(
      { baseUrl: server.baseUrl, fetch: browserFetch() },
      { mcpUrl: null },
    )
    await services.session.devLogin('brice')
    await services.session.current()
    return {
      services,
      sessions: createHttpMissionSessions(server.baseUrl, template.token),
      dispose: server.stop,
    }
  },
  { timeout: 20_000 },
)
