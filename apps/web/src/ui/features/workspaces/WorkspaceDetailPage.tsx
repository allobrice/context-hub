import { useEffect, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router'

import { WorkspaceForbiddenError, WorkspaceNotFoundError } from '@mnemo/domain/shared/errors.ts'
import type { WorkspaceDetail } from '@mnemo/domain/workspaces/types.ts'
import { LoadErrorState } from '../../components/LoadErrorState/LoadErrorState.tsx'
import { Journal } from './Journal.tsx'
import { WorkspaceAside } from './WorkspaceAside.tsx'
import { InactivityBanner } from './InactivityBanner.tsx'
import { OpenQuestions } from './OpenQuestions.tsx'
import { CloseWorkspaceDialog, WorkspaceHeader } from './WorkspaceHeader.tsx'
import { WorkspaceForbidden, WorkspaceNotFound, WorkspaceSkeleton } from './WorkspaceStates.tsx'
import { useJournal, useWorkspace } from './useWorkspaces.ts'
import { questionAnchor, type JournalView } from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

/** Détail d'un workspace (SPEC §7.4, maquettes 26–30 ; refonte UX : SPEC-UX §3, maquette 04). */
export function WorkspaceDetailPage() {
  const { slug = '' } = useParams()
  const query = useWorkspace(slug)

  if (query.isPending) return <WorkspaceSkeleton />
  if (query.isError) {
    if (query.error instanceof WorkspaceForbiddenError) return <WorkspaceForbidden slug={slug} />
    if (query.error instanceof WorkspaceNotFoundError) return <WorkspaceNotFound slug={slug} />
    return (
      <div className={styles.statePage}>
        <LoadErrorState
          error={query.error}
          title="Impossible de charger le workspace"
          onRetry={() => void query.refetch()}
        >
          Le serveur Mnémosyne n’a pas répondu.
        </LoadErrorState>
      </div>
    )
  }
  return <WorkspaceView key={slug} detail={query.data} />
}

function WorkspaceView({ detail }: { detail: WorkspaceDetail }) {
  const { workspace } = detail
  const open = workspace.status === 'open'
  const journal = useJournal(workspace.slug, open)
  const [view, setView] = useState<JournalView>('exchanges')
  const [closing, setClosing] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const journalHeading = useRef<HTMLHeadingElement>(null)
  // Après la fermeture, le bouton qui l'a déclenchée (menu, bandeau) a disparu : focus sur le
  // bandeau « Workspace fermé », après le retour du dialog à son déclencheur.
  const focusClosedBanner = useRef(false)
  useEffect(() => {
    if (closing || !focusClosedBanner.current) return
    // Le détail fermé peut arriver un rendu après la fin du dialog : on attend le bandeau.
    const banner = document.querySelector<HTMLElement>('[data-closed-banner]')
    if (banner === null) return
    focusClosedBanner.current = false
    banner.focus()
  }, [closing, open])
  // Question répondue : le focus passe à la suivante (ou au journal) une fois le détail relu. Le
  // détail relu peut arriver avant la fin de la publication (polling, événement en direct) : la
  // réponse vérifie alors elle-même, sans laisser `answered` armé pour une question future.
  const answered = useRef<number | null>(null)
  const openKey = detail.openQuestions.map((question) => question.seq).join(',')
  const currentOpenKey = useRef(openKey)
  const focusAfterAnswer = (seq: number, key: string): boolean => {
    const remaining = key === '' ? [] : key.split(',')
    if (remaining.includes(String(seq))) return false
    const next = remaining[0]
    const target = next === undefined ? null : document.getElementById(questionAnchor(Number(next)))
    ;(target ?? journalHeading.current)?.focus()
    return true
  }

  useEffect(() => {
    currentOpenKey.current = openKey
    const seq = answered.current
    if (seq !== null && focusAfterAnswer(seq, openKey)) answered.current = null
  }, [openKey])

  // Arrivée par un lien `#question-<seq>` (accueil « À traiter ») : focus sur la question.
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash.startsWith('#question-')) return
    document.getElementById(hash.slice(1))?.focus()
  }, [hash])

  const showQuestion = (seq: number) => {
    document.getElementById(questionAnchor(seq))?.focus()
  }

  return (
    <>
      <title>{`${workspace.title} · Workspaces · Mnémosyne`}</title>
      <WorkspaceHeader
        detail={detail}
        entries={journal.journal.data?.entries ?? []}
        onClose={() => {
          setClosing(true)
        }}
      />
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      <div className={styles.body}>
        <div className={styles.main}>
          {open && (
            <InactivityBanner
              detail={detail}
              onClose={() => {
                setClosing(true)
              }}
              onKept={() => {
                journalHeading.current?.focus()
                setAnnouncement('Bandeau masqué pour 7 jours.')
              }}
            />
          )}
          <OpenQuestions
            slug={workspace.slug}
            questions={detail.openQuestions}
            resolvedCount={detail.resolvedQuestionCount}
            answerable={open}
            onAnswered={(seq, kind) => {
              answered.current = focusAfterAnswer(seq, currentOpenKey.current) ? null : seq
              setAnnouncement(
                kind === 'decision'
                  ? `Réponse à la question #${seq} publiée comme décision.`
                  : `Question #${seq} marquée résolue.`,
              )
            }}
            onShowResolved={() => {
              setView('resolved')
              journalHeading.current?.focus()
            }}
          />
          <Journal
            detail={detail}
            journal={journal}
            view={view}
            onViewChange={setView}
            headingRef={journalHeading}
            onShowQuestion={showQuestion}
            onAnnounce={setAnnouncement}
          />
        </div>
        <WorkspaceAside detail={detail} />
      </div>
      {/* Monté même fermé : il reste ouvert pendant que le détail passe en lecture seule. */}
      <CloseWorkspaceDialog
        slug={workspace.slug}
        title={workspace.title}
        open={closing}
        onDone={(closed) => {
          focusClosedBanner.current = closed
          setClosing(false)
        }}
      />
    </>
  )
}
