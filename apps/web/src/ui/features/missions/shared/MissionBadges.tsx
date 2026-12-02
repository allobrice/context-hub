import type { Priority } from '@context-hub/domain/missions/types.ts'

import { Badge } from '../../../components/Badge/Badge.tsx'
import { cx } from '../../../lib/cx.ts'
import {
  DISPLAY_STATUS_LABELS,
  DISPLAY_STATUS_TONES,
  priorityTone,
  type MissionDisplayStatus,
} from './missionPresentation.ts'
import styles from './MissionShared.module.scss'

/** Priorité en monospace, P1 en danger (maquette 31). */
export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <span
      className={cx(styles.priority, priorityTone(priority) === 'danger' && styles.priorityHigh)}
      title={`Priorité ${priority}`}
    >
      {priority}
    </span>
  )
}

/** Statut affiché (`displayStatus`) : « En attente » pour une mission prête qui attend un prérequis. */
export function MissionStatusBadge({ status }: { status: MissionDisplayStatus }) {
  return (
    <Badge tone={DISPLAY_STATUS_TONES[status]} dot>
      {DISPLAY_STATUS_LABELS[status]}
    </Badge>
  )
}
