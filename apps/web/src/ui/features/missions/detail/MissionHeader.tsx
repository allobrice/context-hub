import { Link } from 'react-router'

import type { Mission, MissionDetail } from '@context-hub/domain/missions/types.ts'

import { paths } from '../../../app/paths.ts'
import { useServices } from '../../../app/providers/servicesContext.ts'
import { Button } from '../../../components/Button/Button.tsx'
import { ButtonLink } from '../../../components/Button/ButtonLink.tsx'
import { LiveIndicator } from '../../../components/LiveIndicator/LiveIndicator.tsx'
import { useLiveConnected } from '../../../app/live/useLiveUpdates.ts'
import { Tag } from '../../../components/Tag/Tag.tsx'
import { Tooltip } from '../../../components/Tooltip/Tooltip.tsx'
import { failureOf } from '../../../lib/errors.ts'
import { LifecycleTimeline } from '../shared/LifecycleTimeline.tsx'
import { MissionStatusBadge, PriorityBadge } from '../shared/MissionBadges.tsx'
import {
  deadlineLabel,
  displayStatus,
  lifecycleSteps,
  scopeLabel,
} from '../shared/missionPresentation.ts'
import type { MissionActionMutation, MissionDialog } from './MissionActionDialogs.tsx'
import { actorName, type RejectAvailability } from './missionDetailPresentation.ts'
import { missionProposal } from './missionProposal.ts'
import styles from './MissionDetail.module.scss'

export interface MissionHeaderProps {
  detail: MissionDetail
  action: MissionActionMutation
  /** Un dialog est ouvert : l'échec d'une action s'y affiche, pas dans l'en-tête. */
  dialogOpen: boolean
  /** « Rejeter… » : indisponible pendant la vérification des dépendantes, ou si une en dépend. */
  reject: RejectAvailability
  onRequest: (dialog: MissionDialog) => void
}

/** En-tête (maquettes 34–38) : fil d'Ariane, priorité, titre, statut, méta, actions et frise. */
export function MissionHeader({
  detail,
  action,
  dialogOpen,
  reject,
  onRequest,
}: MissionHeaderProps) {
  const { clock } = useServices()
  const connected = useLiveConnected()
  const now = clock.now()
  const { mission, events } = detail
  const failure = dialogOpen ? null : failureOf(action.error)

  return (
    <header className={styles.header}>
      <div className={styles.topLine}>
        <nav aria-label="Fil d’Ariane" className={styles.breadcrumb}>
          <Link to={paths.missions()}>Missions</Link>
          <span aria-hidden="true">/</span>
          <span className={styles.crumbSlug}>{mission.slug}</span>
        </nav>
        <LiveIndicator connected={connected} />
      </div>
      <div className={styles.headerMain}>
        <div className={styles.headerText}>
          <div className={styles.titleLine}>
            <PriorityBadge priority={mission.priority} />
            <h1 className={styles.title}>{mission.title}</h1>
          </div>
          <div className={styles.meta}>
            <MissionStatusBadge status={displayStatus(mission)} />
            {mission.tags.map((tag) => (
              <Tag key={tag} name={tag} />
            ))}
            <span>{mission.codeRef.repo}</span>
            <span aria-hidden="true">·</span>
            <span>{scopeLabel(mission.scope)}</span>
            <span aria-hidden="true">·</span>
            <span>{deadlineLabel(mission, now)}</span>
          </div>
        </div>
        <HeaderActions mission={mission} action={action} reject={reject} onRequest={onRequest} />
      </div>
      {failure !== null && (
        <p role="alert" className={styles.inlineError}>
          {failure}
        </p>
      )}
      <LifecycleTimeline
        steps={lifecycleSteps(mission, events, now, (actor) => actorName(actor, detail.userNames))}
      />
    </header>
  )
}

function HeaderActions({
  mission,
  action,
  reject,
  onRequest,
}: {
  mission: Mission
  action: MissionActionMutation
  reject: RejectAvailability
  onRequest: (dialog: MissionDialog) => void
}) {
  const request = (dialog: MissionDialog) => () => {
    action.reset()
    onRequest(dialog)
  }
  const reopen = (
    <Button
      disabled={action.isPending}
      onClick={() => {
        action.mutate({ kind: 'reopen' })
      }}
    >
      Rouvrir
    </Button>
  )
  switch (mission.status) {
    case 'draft':
      return (
        <div className={styles.actions}>
          {/* Même élément dans tous les états : le focus survit au passage checking → available. */}
          <Tooltip content={rejectUnavailableReason(reject)}>
            {(trigger) => (
              <Button
                aria-disabled={reject.kind === 'available' ? undefined : 'true'}
                onClick={reject.kind === 'available' ? request('reject') : undefined}
                {...trigger}
              >
                Rejeter…
              </Button>
            )}
          </Tooltip>
          <Button onClick={request('edit')}>Modifier</Button>
          <Button
            variant="primary"
            disabled={action.isPending}
            onClick={() => {
              action.mutate({ kind: 'validate' })
            }}
          >
            Valider la mission
          </Button>
        </div>
      )
    case 'ready':
      return (
        <div className={styles.actions}>
          <Button onClick={request('drop')}>Abandonner…</Button>
          <Button onClick={request('edit')}>Modifier</Button>
        </div>
      )
    case 'in_progress':
      return (
        <div className={styles.actions}>
          <Button onClick={request('release')}>Libérer</Button>
        </div>
      )
    case 'done':
      return (
        <div className={styles.actions}>
          {reopen}
          <ButtonLink to={paths.proposeContext(missionProposal(mission))}>
            Proposer comme contexte
          </ButtonLink>
        </div>
      )
    case 'dropped':
      return <div className={styles.actions}>{reopen}</div>
    case 'expired':
      return null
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
