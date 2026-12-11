import { useState } from 'react'

import type { WorkspaceDetail } from '@mnemo/domain/workspaces/types.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { Button } from '../../components/Button/Button.tsx'
import { plural } from '../../lib/format.ts'
import { isKeptOpen, keepOpen } from './keepOpenStorage.ts'
import { elapsedDays } from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

/**
 * Workspace inactif (7 j sans activité, statut dérivé `inactive`) : « Le travail est fini ? »
 * (SPEC-UX §3). « Garder ouvert » masque le bandeau 7 jours dans ce navigateur.
 */
export function InactivityBanner({
  detail,
  onClose,
  onKept,
}: {
  detail: WorkspaceDetail
  onClose: () => void
  /** Le bandeau disparaît avec le bouton focalisé : la page reprend le focus. */
  onKept: () => void
}) {
  const { clock } = useServices()
  const slug = detail.workspace.slug
  const [kept, setKept] = useState(() => isKeptOpen(slug, clock.now()))
  if (detail.displayStatus !== 'inactive' || kept) return null
  const days = elapsedDays(detail.workspace.lastActivityAt, clock.now())
  return (
    <section aria-label="Workspace inactif" className={styles.inactivity}>
      <p className={styles.grow}>
        Aucune activité depuis {plural(days, 'jour', 'jours')}. Le travail est fini ?
      </p>
      <Button
        onClick={() => {
          keepOpen(slug, clock.now())
          setKept(true)
          onKept()
        }}
      >
        Garder ouvert
      </Button>
      <Button onClick={onClose}>Fermer le workspace</Button>
    </section>
  )
}
