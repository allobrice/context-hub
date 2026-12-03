/** Réglages du client d'écoute, sans Postgres (le comportement réel : `*.postgres.test.ts`). */
import { describe, expect, it } from 'vitest'

import { DEFAULT_LISTEN_RETRY, listenClientConfig } from './PgListenSource.ts'

describe('PgListenSource : réglages', () => {
  it('reprend en 5 s au plus après une coupure', () => {
    expect(DEFAULT_LISTEN_RETRY.maxMs).toBe(5_000)
  })

  it('active le keepalive TCP du client dédié (coupure silencieuse détectée)', () => {
    expect(listenClientConfig('postgres://h/db')).toEqual({
      connectionString: 'postgres://h/db',
      keepAlive: true,
    })
  })
})
