import { describe, expect, it } from 'vitest'

import { RepositoryUnavailableError, UnauthorizedError } from '../../../application/errors.ts'
import { providersErrorMessage } from './loginMessages.ts'

describe('providersErrorMessage', () => {
  it('401 : serveur d’une version antérieure, jamais « session expirée »', () => {
    const message = providersErrorMessage(new UnauthorizedError())
    expect(message).toContain('version antérieure')
    expect(message).not.toContain('session')
  })

  it('panne : serveur injoignable, avec le code technique', () => {
    expect(
      providersErrorMessage(new RepositoryUnavailableError('NETWORK', 'fetch failed', '—')),
    ).toBe(
      'Le serveur Context Hub ne répond pas (NETWORK · fetch failed · req —). Réessayez dans un instant.',
    )
  })
})
