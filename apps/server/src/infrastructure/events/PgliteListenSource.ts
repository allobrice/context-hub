import type { PGlite } from '@electric-sql/pglite'

import type { ListenSource } from '../../application/ports/LiveChanges.ts'
import { LIVE_CHANNEL } from './liveTables.ts'

/** Écoute du canal sur l'instance PGlite des tests : une seule connexion, jamais de reconnexion. */
export class PgliteListenSource implements ListenSource {
  private readonly client: PGlite

  constructor(client: PGlite) {
    this.client = client
  }

  async start(handlers: {
    onTable(table: string): void
    onReconnected(): void
  }): Promise<() => Promise<void>> {
    return this.client.listen(LIVE_CHANNEL, (table) => {
      handlers.onTable(table)
    })
  }
}
