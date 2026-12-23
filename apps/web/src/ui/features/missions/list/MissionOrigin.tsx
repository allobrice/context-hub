import { useState } from 'react'

import { MissionBatchNotFoundError } from '@mnemo/domain/missions/errors.ts'
import type { MissionBatch } from '@mnemo/domain/missions/types.ts'

import { Button } from '../../../components/Button/Button.tsx'
import { ConfirmDialog } from '../../../components/ConfirmDialog/ConfirmDialog.tsx'
import { Skeleton } from '../../../components/Skeleton/Skeleton.tsx'
import { Tooltip } from '../../../components/Tooltip/Tooltip.tsx'
import { VisuallyHidden } from '../../../components/VisuallyHidden/VisuallyHidden.tsx'
import { failureMessage, failureOf } from '../../../lib/errors.ts'
import { cx } from '../../../lib/cx.ts'
import { plural } from '../../../lib/format.ts'
import { batchSegments, type MissionDisplayStatus } from '../shared/missionPresentation.ts'
import { useBatchWaitingCount, useMissionBatch, usePurgeBatch } from '../shared/useMissions.ts'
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
export function MissionOrigin({
  batchId,
  onPurged,
}: {
  batchId: string
  /** Après « Supprimer le lot » : le lot n'existe plus, la file quitte son filtre. */
  onPurged: () => void
}) {
  const query = useMissionBatch(batchId)
  const waiting = useBatchWaitingCount(batchId)
  // L'attente ne figure pas dans le lot : sans elle, la légende compterait les missions en attente
  // parmi les prêtes. Un échec de cette lecture n'empêche pas d'afficher le lot : les prêtes ne
  // sont alors pas séparées, et le bloc le dit (`waiting` null).
  const isPending = query.isPending || waiting.isPending
  // Un lot introuvable (purgé, 404) garde l'ancien `data` à la relecture : ne jamais l'afficher.
  // Toute autre erreur (réseau, 5xx) sur une relecture garde le panneau déjà affiché ; sans
  // donnée, l'alerte générique s'affiche.
  const failed =
    query.isError && (query.error instanceof MissionBatchNotFoundError || query.data === undefined)
  return (
    <div className={styles.originWrap}>
      {failed && (
        <div className={styles.origin} role="alert">
          {failureMessage(query.error)}
        </div>
      )}
      {!failed && isPending && (
        <div className={cx(styles.origin, styles.originLoading)} role="status" aria-busy="true">
          <VisuallyHidden>Chargement de l’origine des missions</VisuallyHidden>
          <Skeleton width={260} height={14} />
          <Skeleton width={360} height={8} />
        </div>
      )}
      {!failed && query.data && !isPending && (
        <OriginPanel
          batch={query.data}
          waiting={waiting.isError ? null : waiting.data}
          onPurged={onPurged}
        />
      )}
    </div>
  )
}

const WAITING_UNKNOWN =
  'Attente non vérifiée : des missions prêtes attendent peut-être un prérequis.'

/** `waiting` : missions en attente parmi les prêtes ; null si leur lecture a échoué. */
function OriginPanel({
  batch,
  waiting,
  onPurged,
}: {
  batch: MissionBatch
  waiting: number | null
  onPurged: () => void
}) {
  const segments = batchSegments(batch.counts, waiting ?? 0)
  const counted = `${plural(batch.total, 'mission', 'missions')} : ${segments
    .map((segment) => segment.label)
    .join(', ')}`
  const summary = waiting === null ? `${counted}. ${WAITING_UNKNOWN}` : counted
  return (
    <section className={styles.origin} aria-label="Origine des missions">
      <div className={styles.originText}>
        <span className={styles.originEyebrow}>Origine</span>
        <span className={styles.originLabel}>Lot {batch.batchId}</span>
        <span className={styles.originMeta}>
          {batch.label} ·{' '}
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
      <div className={styles.originActions}>
        <PurgeBatch batch={batch} onPurged={onPurged} />
      </div>
    </section>
  )
}

/** Missions du lot encore vivantes (à valider, prêtes, en cours) : elles interdisent la purge. */
function livingCount(counts: MissionBatch['counts']): number {
  return counts.draft + counts.ready + counts.in_progress
}

/**
 * « Supprimer le lot » : actif seulement quand toutes les missions sont closes (terminées,
 * abandonnées, expirées). Le serveur refuse de toute façon un lot qui a une mission vivante.
 */
function PurgeBatch({ batch, onPurged }: { batch: MissionBatch; onPurged: () => void }) {
  const [open, setOpen] = useState(false)
  const purge = usePurgeBatch(batch.batchId, onPurged)
  const living = livingCount(batch.counts)
  const close = () => {
    purge.reset()
    setOpen(false)
  }
  return (
    <>
      <Tooltip
        content={
          living === 0
            ? null
            : `${plural(living, 'mission est encore', 'missions sont encore')} à valider, prêtes ou en cours : le lot ne peut être supprimé que lorsqu’elles sont toutes closes.`
        }
      >
        {(trigger) => (
          <Button
            aria-disabled={living === 0 ? undefined : 'true'}
            onClick={
              living === 0
                ? () => {
                    setOpen(true)
                  }
                : undefined
            }
            {...trigger}
          >
            Supprimer le lot
          </Button>
        )}
      </Tooltip>
      <ConfirmDialog
        open={open}
        tone="danger"
        title="Supprimer le lot ?"
        confirmLabel="Supprimer le lot"
        pending={purge.isPending}
        error={failureOf(purge.error)}
        onCancel={close}
        onConfirm={() => {
          purge.mutate(undefined, {
            onSuccess: () => {
              setOpen(false)
            },
          })
        }}
      >
        <p>
          {plural(batch.total, 'mission sera supprimée', 'missions seront supprimées')}{' '}
          définitivement avec le lot « {batch.batchId} ». Leur historique est conservé en base (non
          consultable dans l’UI).
        </p>
      </ConfirmDialog>
    </>
  )
}
