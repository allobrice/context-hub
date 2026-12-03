import type { LiveDomain } from '@context-hub/domain/live/events.ts'

/** Signal émis vers l'UI : jamais de contenu ni d'identifiant, seulement des domaines à rafraîchir. */
export type LiveSignal =
  | { readonly kind: 'changed'; readonly domains: readonly LiveDomain[] }
  | { readonly kind: 'resync' }

/** Changements regroupés par domaine, tels que le serveur les diffuse (SSE). */
export interface LiveChanges {
  subscribe(listener: (signal: LiveSignal) => void): () => void
  close(): Promise<void>
}

/** Source de notifications brutes (nom de table) : LISTEN Postgres en production, PGlite en test. */
export interface ListenSource {
  /** Démarre l'écoute ; renvoie la fonction d'arrêt. */
  start(handlers: {
    onTable(table: string): void
    onReconnected(): void
  }): Promise<() => Promise<void>>
}

/** Sans effet : pour les outils en ligne de commande qui ne diffusent rien. */
export const noLiveChanges: LiveChanges = {
  subscribe: () => () => undefined,
  close: () => Promise.resolve(),
}
