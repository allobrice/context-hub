import { describe, expect, it } from 'vitest'

import { UnauthorizedError } from '../../application/errors.ts'
import { createApiClient } from './apiClient.ts'
import { CSRF_HEADER, CsrfToken, csrfMiddleware } from './csrf.ts'
import { HttpSessionRepository } from './HttpSessionRepository.ts'

interface Sent {
  readonly method: string
  readonly url: string
  readonly csrf: string | null
}

/** Faux serveur : session ouverte tant que `signedIn`, requêtes reçues dans `sent`. */
function setup(signedIn = true) {
  const sent: Sent[] = []
  const state = { signedIn }
  const fetch = (info: RequestInfo | URL): Promise<Response> => {
    const input = info instanceof Request ? info : new Request(info)
    sent.push({ method: input.method, url: input.url, csrf: input.headers.get(CSRF_HEADER) })
    const json = (status: number, body: unknown) =>
      Promise.resolve(
        new Response(body === null ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    if (input.url.endsWith('/api/auth/me')) {
      return state.signedIn
        ? json(200, { user: { id: 'brice', name: 'Brice' }, channel: 'ui', csrfToken: 'tok-1' })
        : json(401, { code: 'UNAUTHORIZED', message: 'Session absente' })
    }
    if (input.url.endsWith('/api/auth/logout')) {
      state.signedIn = false
      return json(204, null)
    }
    return json(200, { github: true, devLogin: false })
  }
  const client = createApiClient({ baseUrl: 'http://ui.test', fetch })
  const csrf = new CsrfToken()
  client.use(csrfMiddleware(csrf))
  return { repository: new HttpSessionRepository(client, 'http://ui.test', csrf), sent }
}

describe('HttpSessionRepository', () => {
  it('lit la session et ajoute son jeton CSRF aux mutations seulement', async () => {
    const { repository, sent } = setup()
    expect(await repository.current()).toEqual({
      user: { id: 'brice', name: 'Brice' },
      channel: 'ui',
    })
    await repository.providers()
    await repository.logout()

    expect(sent.map((request) => [request.method, request.csrf])).toEqual([
      ['GET', null],
      ['GET', null],
      ['POST', 'tok-1'],
    ])
  })

  it('oublie le jeton CSRF à la déconnexion', async () => {
    const { repository, sent } = setup()
    await repository.current()
    await repository.logout()
    await repository.devLogin('brice')
    expect(sent.at(-1)).toMatchObject({ method: 'POST', csrf: null })
  })

  it('sans session : UnauthorizedError', async () => {
    const { repository } = setup(false)
    await expect(repository.current()).rejects.toBeInstanceOf(UnauthorizedError)
  })

  it('URL de connexion GitHub avec la page de retour', () => {
    const { repository } = setup()
    expect(repository.loginUrl('/missions?filter=ready')).toBe(
      'http://ui.test/api/auth/login?returnTo=%2Fmissions%3Ffilter%3Dready',
    )
  })
})
