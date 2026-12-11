import { cx } from '../../lib/cx.ts'
import styles from './LiveIndicator.module.scss'

export interface LiveIndicatorProps {
  /** Flux temps réel ouvert. */
  connected: boolean
  /** Dernière synchronisation en échec : prioritaire sur tout le reste. */
  failed?: boolean
  /** Flux coupé mais écran relu périodiquement (repli) : âge de la dernière mise à jour, en secondes. */
  secondsAgo?: number
  className?: string | undefined
}

/**
 * Indicateur « En direct » (journal, file des missions, détail d'une mission). Le libellé porte
 * toujours l'information : la couleur du point n'est qu'un renfort.
 */
export function LiveIndicator({
  connected,
  failed = false,
  secondsAgo,
  className,
}: LiveIndicatorProps) {
  const warn = failed || (!connected && secondsAgo === undefined)
  return (
    <span role="status" className={cx(styles.live, className)}>
      <span className={cx(styles.dot, warn ? styles.warn : styles.ok)} aria-hidden="true" />
      {label(connected, failed, secondsAgo)}
      {/* L'âge change chaque seconde : hors de la région live, sinon annoncé en continu (SC 4.1.3). */}
      {!failed && !connected && secondsAgo !== undefined && (
        <span aria-hidden="true"> · mis à jour il y a {String(secondsAgo)} s</span>
      )}
    </span>
  )
}

/** État annoncé : il ne change qu'à une connexion, une coupure ou un échec. */
function label(connected: boolean, failed: boolean, secondsAgo: number | undefined): string {
  if (failed) return 'Synchronisation interrompue · nouvel essai automatique'
  if (connected) return 'En direct'
  return secondsAgo === undefined ? 'Temps réel interrompu' : 'En direct'
}
