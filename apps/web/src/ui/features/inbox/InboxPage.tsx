import { useCallback, useRef, useState } from 'react'

import { paths } from '../../app/paths.ts'
import { LiveStatusIndicator } from '../../app/live/LiveStatusIndicator.tsx'
import { ButtonLink } from '../../components/Button/ButtonLink.tsx'
import { EmptyState } from '../../components/EmptyState/EmptyState.tsx'
import { useMissionList } from '../missions/shared/useMissions.ts'
import { DraftsToPublish } from './DraftsToPublish.tsx'
import { InboxAside } from './InboxAside.tsx'
import { MissionsToValidate } from './MissionsToValidate.tsx'
import { SessionQuestions } from './SessionQuestions.tsx'
import { TO_VALIDATE_QUERY, useMyDrafts, useOpenQuestions } from './useInbox.ts'
import styles from './Inbox.module.scss'

/**
 * Accueil « À traiter » (SPEC-UX §1, maquette 01) : ce qui attend une décision humaine. Trois
 * sections indépendantes (chacune charge, échoue et se masque seule), puis l'état du reste.
 */
export function InboxPage() {
  const [announcement, setAnnouncement] = useState('')
  const titleRef = useRef<HTMLHeadingElement>(null)
  // Vider puis réécrire : un message identique au précédent (« 1 validée ») est annoncé à nouveau.
  const announce = useCallback((text: string) => {
    setAnnouncement('')
    window.requestAnimationFrame(() => {
      setAnnouncement(text)
    })
  }, [])
  const focusTitle = useCallback(() => {
    titleRef.current?.focus()
  }, [])
  const nothingToDo = useNothingToDo()

  return (
    <>
      <title>À traiter · Mnémosyne</title>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h1 ref={titleRef} tabIndex={-1} className={styles.title}>
            À traiter
          </h1>
          <span className={styles.subtitle}>
            Ce qui attend une décision de votre part. Le reste avance sans vous.
          </span>
        </div>
        <LiveStatusIndicator />
      </header>
      {/* Annonces des validations ; pas de role="status" : celui de « En direct » (comme Missions). */}
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      <div className={styles.layout}>
        <div className={styles.main}>
          {nothingToDo ? (
            <EmptyState
              icon="check"
              title="Rien à traiter. Les sessions avancent seules."
              actions={<ButtonLink to={paths.missions()}>Voir les missions</ButtonLink>}
            >
              Les missions à valider, les questions des sessions et vos brouillons apparaîtront ici.
            </EmptyState>
          ) : (
            <>
              <MissionsToValidate onAnnounce={announce} onFocusLost={focusTitle} />
              <SessionQuestions />
              <DraftsToPublish />
            </>
          )}
        </div>
        <InboxAside />
      </div>
    </>
  )
}

/** Vrai quand les trois sections ont répondu, toutes vides (une erreur n'est pas « rien »). */
function useNothingToDo(): boolean {
  const missions = useMissionList(TO_VALIDATE_QUERY)
  const questions = useOpenQuestions()
  const drafts = useMyDrafts()
  return (
    missions.data?.items.length === 0 &&
    !missions.isError &&
    questions.data?.total === 0 &&
    !questions.isError &&
    drafts.data?.length === 0 &&
    !drafts.isError
  )
}
