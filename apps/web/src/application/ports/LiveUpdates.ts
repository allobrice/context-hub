import type { LiveDomain } from '@context-hub/domain/live/events.ts'

/**
 * Événement temps réel reçu par l'UI : `changed` nomme les domaines modifiés côté serveur (jamais de
 * contenu ni d'identifiant) ; `resync` signale que des événements ont pu être manqués (reconnexion,
 * changement d'onglet meneur) et qu'il faut tout relire.
 */
export type LiveEvent =
  | { readonly kind: 'changed'; readonly domains: readonly LiveDomain[] }
  | { readonly kind: 'resync' }

/** Flux des changements serveur, partagé par l'application (un abonnement par consommateur). */
export interface LiveUpdates {
  /** S'abonne aux événements ; le flux s'ouvre au premier abonné et se ferme après le dernier. */
  subscribe(listener: (event: LiveEvent) => void): () => void
  /** Vrai quand le flux est ouvert (entre un `ready` du serveur et l'erreur suivante). */
  readonly connected: boolean
  /** Prévient à chaque changement de `connected`. */
  onConnectedChange(listener: () => void): () => void
}
