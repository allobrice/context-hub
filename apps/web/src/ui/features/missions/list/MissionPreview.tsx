import { useId, useState, type Ref } from 'react'

import { promptSection } from '@mnemo/domain/missions/template.ts'
import type { Mission, MissionDetail } from '@mnemo/domain/missions/types.ts'

import { paths } from '../../../app/paths.ts'
import { useServices } from '../../../app/providers/servicesContext.ts'
import { Button } from '../../../components/Button/Button.tsx'
import { ButtonLink } from '../../../components/Button/ButtonLink.tsx'
import { MarkdownView } from '../../../components/Markdown/MarkdownView.tsx'
import { Skeleton } from '../../../components/Skeleton/Skeleton.tsx'
import { Tooltip } from '../../../components/Tooltip/Tooltip.tsx'
import { cx } from '../../../lib/cx.ts'
import { failureOf } from '../../../lib/errors.ts'
import type { MissionActionMutation, MissionDialog } from '../detail/MissionActionDialogs.tsx'
import { userNameOf, type RejectAvailability } from '../detail/missionDetailPresentation.ts'
import { MissionStatusBadge } from '../shared/MissionBadges.tsx'
import {
  codeRefState,
  deadlineLabel,
  displayStatus,
  scopeLabel,
} from '../shared/missionPresentation.ts'
import styles from './MissionsPage.module.scss'

export interface MissionPreviewProps {
  detail: MissionDetail
  action: MissionActionMutation
  /** Un dialog est ouvert : l'échec d'une action s'y affiche, pas dans l'aperçu. */
  dialogOpen: boolean
  reject: RejectAvailability
  /** « Valider et passer à la suivante » (V). */
  onValidate: () => void
  onRequest: (dialog: MissionDialog) => void
  /** Sous 1100 px : l'aperçu occupe l'écran, « Retour » ramène à la liste. */
  onBack: (() => void) | null
  /** La mission a quitté la liste affichée : un avis le dit (elle reste affichée). */
  outOfList: boolean
  /** Titre de l'aperçu : reçoit le focus en plein écran. */
  titleRef: Ref<HTMLHeadingElement>
}

/** Première lettre en minuscule, pour un libellé repris dans une phrase (« à jour (0c40735) »). */
function inline(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1)
}

/**
 * Aperçu de la mission sélectionnée (SPEC-UX §2) : statut, portée, échéance, code d'origine ; titre ;
 * actions ; résumé (Constat, Objectif) puis prompt complet dépliable ; scan, auteur, lot. Le prompt
 * est une donnée non fiable : rendu par `MarkdownView`, comme dans le détail.
 */
export function MissionPreview({
  detail,
  action,
  dialogOpen,
  reject,
  onValidate,
  onRequest,
  onBack,
  outOfList,
  titleRef,
}: MissionPreviewProps) {
  const { clock } = useServices()
  const now = clock.now()
  const { mission } = detail
  const code = codeRefState(mission)
  const titleId = useId()
  const failure = dialogOpen ? null : failureOf(action.error)

  return (
    <article className={styles.preview} aria-labelledby={titleId}>
      {onBack !== null && (
        <Button variant="ghost" size="sm" className={styles.back} onClick={onBack}>
          Retour à la liste
        </Button>
      )}
      {outOfList && (
        <p className={styles.previewNotice}>
          Cette mission n’est plus dans cet onglet (validée, reprise ou modifiée entre-temps).
          Choisissez une mission dans la liste pour continuer.
        </p>
      )}
      <div className={styles.previewHeader}>
        <p className={styles.previewMeta}>
          <MissionStatusBadge status={displayStatus(mission)} />
          <span>
            {scopeLabel(mission.scope).toLowerCase()} · {deadlineLabel(mission, now)} · code
            d’origine{' '}
          </span>
          <span className={code.tone === 'ok' ? styles.ok : styles.warn} title={code.title}>
            {inline(code.label)}
          </span>
        </p>
        {/* Vers la vue complète : en haut à droite, comme dans tout panneau d'aperçu. */}
        <ButtonLink
          size="sm"
          to={paths.mission(mission.slug)}
          aria-label="Ouvrir la page de la mission"
          className={styles.openPage}
        >
          Ouvrir la page
          <Kbd>Entrée</Kbd>
        </ButtonLink>
      </div>
      <h2
        id={titleId}
        ref={titleRef}
        tabIndex={-1}
        data-slug={mission.slug}
        className={styles.previewTitle}
      >
        {mission.title}
      </h2>
      <PreviewActions
        mission={mission}
        action={action}
        reject={reject}
        onValidate={onValidate}
        onRequest={onRequest}
      />
      {failure !== null && (
        <p role="alert" className={styles.previewError}>
          {failure}
        </p>
      )}
      <PreviewSummary key={mission.slug} mission={mission} />
      <p className={styles.previewOrigin}>
        {mission.suspicious ? (
          <span className={styles.warn}>
            Scan : instruction suspecte signalée, relisez le prompt
          </span>
        ) : (
          <span className={styles.ok}>Scan : aucun secret, aucune instruction suspecte</span>
        )}
        <span>
          {' '}
          · créée par{' '}
          {mission.origin.session === null
            ? userNameOf(mission.origin.createdBy, detail.userNames)
            : `${mission.origin.session.sessionLabel} (${mission.origin.session.userName})`}{' '}
          · origine « {mission.origin.label} »
          {mission.origin.batchId !== null && (
            <>
              {' '}
              · lot <span className={styles.mono}>{mission.origin.batchId}</span>
            </>
          )}
        </span>
      </p>
      <p className={styles.previewHint}>
        Clavier : J / K ou flèches pour naviguer, X pour cocher, Échap pour vider la sélection, V
        pour valider, E pour modifier, Entrée pour ouvrir la page de la mission.
      </p>
    </article>
  )
}

/** Résumé : Constat et « Ce que la session fera » (Objectif), puis le prompt complet à la demande. */
function PreviewSummary({ mission }: { mission: Mission }) {
  const [expanded, setExpanded] = useState(false)
  const promptId = useId()
  const finding = promptSection(mission.prompt, 'finding')
  const objective = promptSection(mission.prompt, 'objective')
  return (
    <section className={styles.summaryPanel} aria-label="Résumé de la mission">
      <h3 className={styles.summaryHeading}>Constat</h3>
      {finding === null ? (
        <p className={styles.summaryText}>{mission.summary}</p>
      ) : (
        <MarkdownView content={finding} variant="compact" className={styles.summaryText} />
      )}
      {objective !== null && (
        <>
          <h3 className={styles.summaryHeading}>Ce que la session fera</h3>
          <MarkdownView content={objective} variant="compact" className={styles.summaryText} />
        </>
      )}
      <button
        type="button"
        className={styles.summaryToggle}
        aria-expanded={expanded}
        aria-controls={promptId}
        onClick={() => {
          setExpanded((value) => !value)
        }}
      >
        {expanded ? 'Masquer le prompt complet' : 'Lire le prompt complet'}
      </button>
      <div id={promptId} hidden={!expanded}>
        {expanded && (
          <MarkdownView content={mission.prompt} variant="compact" className={styles.fullPrompt} />
        )}
      </div>
    </section>
  )
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className={styles.kbd} aria-hidden="true">
      {children}
    </kbd>
  )
}

function PreviewActions({
  mission,
  action,
  reject,
  onValidate,
  onRequest,
}: {
  mission: Mission
  action: MissionActionMutation
  reject: RejectAvailability
  onValidate: () => void
  onRequest: (dialog: MissionDialog) => void
}) {
  const request = (dialog: MissionDialog) => () => {
    action.reset()
    onRequest(dialog)
  }
  const edit = (
    <Button onClick={request('edit')} aria-keyshortcuts="E">
      Modifier <Kbd>E</Kbd>
    </Button>
  )
  switch (mission.status) {
    case 'draft':
      return (
        <div className={styles.previewActions}>
          <Button
            variant="primary"
            aria-disabled={action.isPending || undefined}
            aria-keyshortcuts="V"
            onClick={onValidate}
          >
            Valider et passer à la suivante <Kbd>V</Kbd>
          </Button>
          {edit}
          {/* Même élément dans tous les états : le focus survit au passage checking → available. */}
          <Tooltip content={rejectUnavailableReason(reject)}>
            {(trigger) => (
              <Button
                className={cx(styles.rejectButton)}
                aria-disabled={reject.kind === 'available' ? undefined : 'true'}
                onClick={reject.kind === 'available' ? request('reject') : undefined}
                {...trigger}
              >
                Rejeter…
              </Button>
            )}
          </Tooltip>
        </div>
      )
    case 'ready':
      return (
        <div className={styles.previewActions}>
          {edit}
          <Button onClick={request('drop')}>Abandonner…</Button>
        </div>
      )
    case 'in_progress':
      return (
        <div className={styles.previewActions}>
          <Button onClick={request('release')}>Libérer…</Button>
        </div>
      )
    case 'done':
    case 'dropped':
    case 'expired':
      return (
        <div className={styles.previewActions}>
          <Button
            aria-disabled={action.isPending || undefined}
            onClick={() => {
              if (action.isPending) return
              action.mutate({ kind: 'reopen' })
            }}
          >
            Rouvrir
          </Button>
        </div>
      )
  }
}

/** Info-bulle de « Rejeter… » : pourquoi il est indisponible, ou rien. */
function rejectUnavailableReason(reject: RejectAvailability): string | null {
  switch (reject.kind) {
    case 'available':
      return null
    case 'checking':
      return 'Vérification des missions qui en dépendent…'
    case 'blocked': {
      const { dependents } = reject
      return `Impossible de rejeter : ${dependents.join(', ')} en ${dependents.length > 1 ? 'dépendent' : 'dépend'}.`
    }
  }
}

export function MissionPreviewSkeleton() {
  return (
    <div className={styles.preview} aria-busy="true" aria-label="Chargement de la mission">
      <Skeleton width={260} height={12} />
      <Skeleton width="80%" height={22} />
      <Skeleton width={340} height={32} />
      <Skeleton width="100%" height={140} />
    </div>
  )
}
