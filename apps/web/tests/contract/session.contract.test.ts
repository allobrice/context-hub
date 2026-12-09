// @vitest-environment node
/**
 * Session cookie de l'UI contre le vrai serveur : connexion de dev, jeton CSRF sur les mutations,
 * déconnexion. Le navigateur est simulé par un fetch qui garde le cookie et envoie l'en-tête
 * `Origin` du front, comme le fait un navigateur sur une requête de même origine.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { RepositoryUnavailableError, UnauthorizedError } from '../../src/application/errors.ts'
import { createApiClient } from '../../src/infrastructure/http/apiClient.ts'
import { CsrfToken, csrfMiddleware } from '../../src/infrastructure/http/csrf.ts'
import { HttpSessionRepository } from '../../src/infrastructure/http/HttpSessionRepository.ts'
import { HttpTaxonomyRepository } from '../../src/infrastructure/http/HttpTaxonomyRepository.ts'
import {
  browserFetch,
  DEV_LOGIN_ENV,
  removeTemplate,
  seedTemplate,
  startServer,
  type RunningServer,
  type SeededTemplate,
} from './testServer.ts'

let template: SeededTemplate
let server: RunningServer

beforeAll(async () => {
  template = await seedTemplate()
  server = await startServer(template, DEV_LOGIN_ENV)
}, 60_000)

afterAll(async () => {
  await server.stop()
  await removeTemplate(template)
})

/** Navigateur simulé : un cookie de session, l'Origin du front. */
function browser(withCsrf = true) {
  const fetch = browserFetch()
  const client = createApiClient({ baseUrl: server.baseUrl, fetch })
  const csrf = new CsrfToken()
  if (withCsrf) client.use(csrfMiddleware(csrf))
  return {
    session: new HttpSessionRepository(client, server.baseUrl, csrf),
    taxonomy: new HttpTaxonomyRepository(client),
  }
}

describe('session cookie de l’UI (serveur réel)', () => {
  it('annonce la connexion de dev et pas GitHub', async () => {
    expect(await browser().session.providers()).toEqual({ github: false, devLogin: true })
  })

  it('sans session : 401 ; connexion de dev, puis canal ui', async () => {
    const { session } = browser()
    await expect(session.current()).rejects.toBeInstanceOf(UnauthorizedError)
    await session.devLogin('brice')
    expect(await session.current()).toMatchObject({ user: { id: 'brice' }, channel: 'ui' })
  })

  it('compte inconnu : 401', async () => {
    await expect(browser().session.devLogin('personne')).rejects.toBeInstanceOf(UnauthorizedError)
  })

  it('une mutation passe avec le jeton CSRF, est refusée sans', async () => {
    const withToken = browser()
    await withToken.session.devLogin('brice')
    await withToken.session.current()
    const created = await withToken.taxonomy.createCollection({
      name: 'Contrat session',
      description: '',
    })
    expect(created.name).toBe('Contrat session')

    const withoutToken = browser(false)
    await withoutToken.session.devLogin('brice')
    await withoutToken.session.current()
    await expect(
      withoutToken.taxonomy.createCollection({ name: 'Refusée', description: '' }),
    ).rejects.toBeInstanceOf(RepositoryUnavailableError)
  })

  it('après déconnexion, la session ne sert plus', async () => {
    const { session } = browser()
    await session.devLogin('brice')
    await session.current()
    await session.logout()
    await expect(session.current()).rejects.toBeInstanceOf(UnauthorizedError)
  })
})
