import type { MissionBatch } from '@context-hub/domain/missions/types.ts'

import { Skeleton } from '../../../components/Skeleton/Skeleton.tsx'
import { VisuallyHidden } from '../../../components/VisuallyHidden/VisuallyHidden.tsx'
import { cx } from '../../../lib/cx.ts'
import { plural } from '../../../lib/format.ts'
import { batchSegments, type MissionDisplayStatus } from '../shared/missionPresentation.ts'
import { useBatchWaitingCount, useMissionBatch } from '../shared/useMissions.ts'
import styles from './MissionsPage.module.scss'

/** Couleur de chaque statut dans la barre d'avancement (maquette 31). */
const SEGMENT_CLASSES: Readonly<Record<MissionDisplayStatus, string | undefined>> = {
  done: styles.segmentDone,
  in_progress: styles.segmentInProgress,
  ready: styles.segmentReady,
  waiting: styles.segmentWaiting,
  draft: styles.segmentDraft,
  dropped: styles.segmentClosed,
  expired: styles.segmentClosed,
}

const createdAtFormat = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

/** « 25 nov., 14:02 » (maquette 31). */
function formatCreatedAt(iso: string): string {
  return createdAtFormat.format(new Date(iso))
}

/** Bloc « Origine » : affiché seulement quand la file est filtrée sur un lot (SPEC §8.4). */
export function MissionOrigin({ batchId }: { batchId: string }) {
  const query = useMissionBatch(batchId)
  const waiting = useBatchWaitingCount(batchId)
  // L'attente ne figure pas dans le lot : sans elle, la légende compterait les missions en attente
  // parmi les prêtes. Un échec de cette lecture n'empêche pas d'afficher le lot : les prêtes ne
  // sont alors pas séparées, et le bloc le dit (`waiting` null).
  const isPending = query.isPending || waiting.isPending
  return (
    <div className={styles.originWrap}>
      {isPending && (
        <div className={cx(styles.origin, styles.originLoading)} role="status" aria-busy="true">
          <VisuallyHidden>Chargement de l’origine des missions</VisuallyHidden>
          <Skeleton width={260} height={14} />
          <Skeleton width={360} height={8} />
        </div>
      )}
      {query.data && !isPending && (
        <OriginPanel batch={query.data} waiting={waiting.isError ? null : waiting.data} />
      )}
    </div>
  )
}

const WAITING_UNKNOWN =
  'Attente non vérifiée : des missions prêtes attendent peut-être un prérequis.'

/** `waiting` : missions en attente parmi les prêtes ; null si leur lecture a échoué. */
function OriginPanel({ batch, waiting }: { batch: MissionBatch; waiting: number | null }) {
  const segments = batchSegments(batch.counts, waiting ?? 0)
  const counted = `${plural(batch.total, 'mission', 'missions')} : ${segments
    .map((segment) => segment.label)
    .join(', ')}`
  const summary = waiting === null ? `${counted}. ${WAITING_UNKNOWN}` : counted
  return (
    <section className={styles.origin} aria-label="Origine des missions">
      <div className={styles.originText}>
        <span className={styles.originEyebrow}>Origine</span>
        <span className={styles.originLabel}>{batch.label}</span>
        <span className={styles.originMeta}>
          {batch.session && (
            <>
              Session <span className={styles.mono}>{batch.session.sessionLabel}</span> (
              {batch.session.userName}) ·{' '}
            </>
          )}
          {batch.repo} @ <span className={styles.mono}>{batch.commit}</span> ·{' '}
          {formatCreatedAt(batch.createdAt)}
        </span>
      </div>
      <div className={styles.progress}>
        <div className={styles.progressBar} role="img" aria-label={summary}>
          {segments.map((segment) => (
            <span
              key={segment.status}
              className={SEGMENT_CLASSES[segment.status]}
              style={{ width: `${String((segment.count / batch.total) * 100)}%` }}
            />
          ))}
        </div>
        <ul className={styles.legend} aria-hidden="true">
          {segments.map((segment) => (
            <li key={segment.status} className={styles.legendItem}>
              <span className={cx(styles.legendDot, SEGMENT_CLASSES[segment.status])} />
              {segment.label}
            </li>
          ))}
        </ul>
        {waiting === null && (
          <span className={styles.originNote} aria-hidden="true">
            {WAITING_UNKNOWN}
          </span>
        )}
      </div>
    </section>
  )
}
