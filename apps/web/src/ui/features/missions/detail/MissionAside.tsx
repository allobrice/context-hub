import { useId } from 'react'
import { Link } from 'react-router'

import {
  MISSION_RESERVATION_MINUTES,
  type InProgressMission,
  type Mission,
  type MissionDetail,
  type MissionView,
} from '@mnemo/domain/missions/types.ts'
import { pendingPrerequisites } from '@mnemo/domain/missions/dependencies.ts'
import { isLeaseExpired } from '@mnemo/domain/sessions/lease.ts'

import { paths } from '../../../app/paths.ts'
import { useServices } from '../../../app/providers/servicesContext.ts'
import { Button } from '../../../components/Button/Button.tsx'
import { CopyField } from '../../../components/CopyField/CopyField.tsx'
import { Icon } from '../../../components/Icon/Icon.tsx'
import { cx } from '../../../lib/cx.ts'
import { formatRelativeDate, formatShortDateTime } from '../../../lib/format.ts'
import { useWorkspaceList } from '../../workspaces/useWorkspaces.ts'
import { MissionStatusBadge } from '../shared/MissionBadges.tsx'
import { elapsedLabel, scopeLabel, shortCommit } from '../shared/missionPresentation.ts'
import {
  codeFileStates,
  formatDayMonth,
  historyItems,
  prerequisitesFoot,
  userNameOf,
} from './missionDetailPresentation.ts'
import styles from './MissionDetail.module.scss'

const MINUTE = 60_000

export interface MissionAsideProps {
  detail: MissionDetail
  onRelease: () => void
}

/** Colonne de droite (maquettes 34–38) : panneaux selon le statut, puis origine et historique. */
export function MissionAside({ detail, onRelease }: MissionAsideProps) {
  const { mission } = detail
  return (
    <aside className={styles.aside} aria-label="Prise, code d’origine et historique">
      {/* En attente : la prise est refusée tant qu'un prérequis n'est pas terminé. */}
      {mission.status === 'ready' && !mission.waiting && <TakePanel mission={mission} />}
      {mission.status === 'in_progress' && <HoldPanel mission={mission} onRelease={onRelease} />}
      {mission.dependsOn.length > 0 && <PrerequisitesPanel mission={mission} />}
      <CodePanel mission={mission} />
      <OriginPanel detail={detail} />
      <HistoryPanel detail={detail} />
    </aside>
  )
}

function TakePanel({ mission }: { mission: Mission }) {
  const headingId = useId()
  const firstTag = mission.tags[0]
  return (
    <section aria-labelledby={headingId} className={cx(styles.panel, styles.padded)}>
      <div className={styles.panelTitleLine}>
        <Icon name="terminal" />
        <h2 id={headingId} className={styles.sectionTitle}>
          Prendre depuis Claude Code
        </h2>
      </div>
      <CopyField value={`/mnemo:take ${mission.slug}`} copyLabel="Copier la commande" />
      <span className={styles.small}>
        ou{' '}
        <span className={styles.mono}>
          {firstTag === undefined ? '/mnemo:next' : `/mnemo:next ${firstTag}`}
        </span>{' '}
        pour prendre la mission prête la plus prioritaire.
      </span>
      <ol className={styles.steps}>
        <li>La session réserve la mission. Aucune autre session ne peut la prendre.</li>
        <li>
          Elle vérifie que le code n’a pas changé depuis{' '}
          <span className={styles.mono}>{mission.codeRef.commit}</span>.
        </li>
        <li>
          Elle vous <strong>montre le prompt et demande votre accord</strong> avant d’agir.
        </li>
        <li>Elle traite la mission, puis enregistre le résultat.</li>
      </ol>
      <Link to={paths.mcp} className={styles.pluginLink}>
        Installer le plugin mnemo
      </Link>
    </section>
  )
}

/** Prérequis (missions du même lot) : lien, statut, et ce qui reste à terminer (ou ce qui bloque). */
function PrerequisitesPanel({ mission }: { mission: MissionView }) {
  const headingId = useId()
  const { dependsOn } = mission
  const done = dependsOn.length - pendingPrerequisites(dependsOn).length
  const foot = prerequisitesFoot(mission)
  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Prérequis
        </h2>
        <span className={styles.panelMeta}>
          {done}/{dependsOn.length} {done > 1 ? 'terminés' : 'terminé'}
        </span>
      </div>
      <ul className={styles.list}>
        {dependsOn.map((prereq) => (
          <li key={prereq.slug} className={styles.prereqRow}>
            <span className={styles.prereqText}>
              <Link to={paths.mission(prereq.slug)} className={styles.prereqLink}>
                {prereq.title}
              </Link>
              <span className={styles.prereqSlug}>{prereq.slug}</span>
            </span>
            <MissionStatusBadge status={prereq.status} />
          </li>
        ))}
      </ul>
      <span className={cx(styles.panelFoot, foot.tone === 'warn' && styles.panelFootWarn)}>
        {foot.text}
      </span>
    </section>
  )
}

function HoldPanel({ mission, onRelease }: { mission: InProgressMission; onRelease: () => void }) {
  const { clock } = useServices()
  const now = clock.now()
  const headingId = useId()
  const { session, acquiredAt, expiresAt } = mission.claim
  const expiresMs = Date.parse(expiresAt)
  const lastActivity = new Date(expiresMs - MISSION_RESERVATION_MINUTES * MINUTE).toISOString()
  const minutesLeft = Math.max(0, Math.ceil((expiresMs - now.getTime()) / MINUTE))
  // Échue mais pas encore balayée (prochaine prise ou maintenance horaire) : ne pas afficher
  // « dans 0 min » comme si la session travaillait encore.
  const expired = isLeaseExpired(mission.claim, now)
  return (
    <section
      aria-labelledby={headingId}
      className={cx(styles.panel, styles.padded, styles.holdPanel)}
    >
      <h2 id={headingId} className={styles.sectionTitle}>
        Prise en charge
      </h2>
      <div className={styles.holder}>
        <span className={cx(styles.dot, expired ? styles.warn : styles.ok)} aria-hidden="true" />
        <span className={styles.holderSession}>{session.sessionLabel}</span>
        <span className={styles.small}>
          {session.repo === null ? session.userName : `${session.userName} · ${session.repo}`}
        </span>
      </div>
      <span className={styles.holdText}>
        Réservée depuis {elapsedLabel(acquiredAt, now)}, dernière activité{' '}
        {formatRelativeDate(lastActivity, now)}.{' '}
        {expired ? (
          <>Réservation échue (sera libérée à la prochaine prise) : la mission redeviendra prête.</>
        ) : (
          <>
            La réservation est relâchée automatiquement après {MISSION_RESERVATION_MINUTES} min sans
            activité (dans {minutesLeft} min) : la mission redevient alors prête.
          </>
        )}
      </span>
      <Button size="sm" className={styles.alignStart} onClick={onRelease}>
        Libérer la mission
      </Button>
    </section>
  )
}

function CodePanel({ mission }: { mission: Mission }) {
  const { clock } = useServices()
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Code d’origine
        </h2>
        <span className={styles.panelMeta} title={`Commit ${mission.codeRef.commit}`}>
          {shortCommit(mission.codeRef.commit)}
        </span>
      </div>
      <ul className={styles.list}>
        {codeFileStates(mission).map((file) => (
          <li key={file.path} className={styles.fileRow}>
            <code className={styles.filePath} title={file.path}>
              {file.path}
            </code>
            <span className={cx(styles.fileState, file.changed ? styles.warn : styles.ok)}>
              <span className={styles.dot} aria-hidden="true" />
              {file.changed ? 'modifié' : 'inchangé'}
            </span>
          </li>
        ))}
      </ul>
      <span className={styles.panelFoot}>
        {mission.freshness === null ? (
          'Contrôlé par la session au moment de la prise.'
        ) : (
          <>
            Dernier contrôle par{' '}
            <span className={styles.mono}>{mission.freshness.checkedBy.sessionLabel}</span>{' '}
            {formatRelativeDate(mission.freshness.checkedAt, clock.now())}, refait à chaque prise.
          </>
        )}
      </span>
    </section>
  )
}

function validationText(mission: Mission, name: (userId: string) => string) {
  if (mission.validation !== null) {
    return {
      tone: 'ok',
      text: `Validée par ${name(mission.validation.by)} le ${formatDayMonth(mission.validation.at)}`,
    } as const
  }
  if (mission.status === 'draft') {
    return {
      tone: 'warn',
      text: `En attente (${scopeLabel(mission.scope).toLowerCase()})`,
    } as const
  }
  return { tone: 'neutral', text: 'Non requise' } as const
}

function OriginPanel({ detail }: { detail: MissionDetail }) {
  const headingId = useId()
  const { mission } = detail
  const { origin } = mission
  const name = (userId: string) => userNameOf(userId, detail.userNames)
  const validation = validationText(mission, name)
  return (
    <section aria-labelledby={headingId} className={cx(styles.panel, styles.padded)}>
      <h2 id={headingId} className={styles.sectionTitle}>
        Origine et sécurité
      </h2>
      <dl className={styles.facts}>
        <dt>Créée par</dt>
        <dd>
          {origin.session === null ? (
            name(origin.createdBy)
          ) : (
            <>
              Session <span className={styles.mono}>{origin.session.sessionLabel}</span> (
              {origin.session.userName})
            </>
          )}
        </dd>
        <dt>Depuis</dt>
        <dd>{origin.label}</dd>
        {origin.batchId !== null && (
          <>
            <dt>Lot</dt>
            <dd className={styles.mono}>{origin.batchId}</dd>
          </>
        )}
        {mission.workspaceId !== null && <WorkspaceFact workspaceId={mission.workspaceId} />}
        <dt>Scan</dt>
        {mission.suspicious ? (
          <dd className={styles.warn}>
            Instruction suspecte signalée : relisez le prompt avant de le confier à une session
          </dd>
        ) : (
          <dd className={styles.ok}>Aucun secret, aucune instruction suspecte</dd>
        )}
        <dt>Validation</dt>
        <dd className={cx(validation.tone !== 'neutral' && styles[validation.tone])}>
          {validation.text}
        </dd>
      </dl>
    </section>
  )
}

/**
 * Workspace rattaché : l'API ne donne que son identifiant, le slug vient de la liste des workspaces
 * du lecteur (même cache que l'écran Workspaces). Absent de la liste (non membre) : pas de lien.
 */
function WorkspaceFact({ workspaceId }: { workspaceId: string }) {
  const list = useWorkspaceList('all')
  const workspace = list.data?.items.find((item) => item.workspace.id === workspaceId)?.workspace
  if (workspace === undefined) return null
  return (
    <>
      <dt>Workspace</dt>
      <dd>
        <Link to={paths.workspace(workspace.slug)} className={styles.factLink}>
          {workspace.title}
        </Link>
      </dd>
    </>
  )
}

function HistoryPanel({ detail }: { detail: MissionDetail }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <h2 id={headingId} className={cx(styles.sectionTitle, styles.panelHeading)}>
        Historique
      </h2>
      <ol className={styles.list} aria-label="Historique, du plus récent au plus ancien">
        {historyItems(detail).map((item) => (
          <li key={item.key} className={styles.historyRow}>
            <span className={styles.grow}>{item.label}</span>
            <time dateTime={item.at} className={styles.historyDate}>
              {formatShortDateTime(item.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  )
}
