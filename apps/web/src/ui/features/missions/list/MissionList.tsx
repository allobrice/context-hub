import { useEffect, useRef } from 'react'

import type { MissionQueueFilter, MissionSummary } from '@mnemo/domain/missions/types.ts'

import { useServices } from '../../../app/providers/servicesContext.ts'
import { Button } from '../../../components/Button/Button.tsx'
import { Skeleton } from '../../../components/Skeleton/Skeleton.tsx'
import { cx } from '../../../lib/cx.ts'
import { plural } from '../../../lib/format.ts'
import { MissionStatusBadge, PriorityBadge } from '../shared/MissionBadges.tsx'
import {
  codeRefState,
  isCheckable,
  deadlineLabel,
  displayStatus,
  statusSubline,
  type MissionDisplayStatus,
} from '../shared/missionPresentation.ts'
import styles from './MissionsPage.module.scss'

/** Statut que l'onglet sous-entend : le badge n'est montré que s'il en diffère (ex. « En attente »). */
const TAB_STATUS: Partial<Record<MissionQueueFilter, MissionDisplayStatus>> = {
  to_validate: 'draft',
  ready: 'ready',
  in_progress: 'in_progress',
}

/** Bilan de la dernière validation en lot, affiché sous la barre. */
export interface BatchReport {
  readonly text: string
  /** `ok` : tout est validé ; `warn` : des missions à revoir ; `danger` : le lot a échoué. */
  readonly tone: 'ok' | 'warn' | 'danger'
  /** Missions refusées pour une autre raison qu'un conflit : « titre : raison ». */
  readonly failures: readonly string[]
}

const REPORT_TONES: Readonly<Record<BatchReport['tone'], string | undefined>> = {
  ok: styles.batchReportOk,
  warn: styles.batchReportWarn,
  danger: styles.batchReportDanger,
}

export interface MissionListProps {
  items: readonly MissionSummary[]
  filter: MissionQueueFilter
  /** Mission affichée dans l'aperçu (`aria-current`), si elle est dans la liste. */
  selected: string | null
  /**
   * Ligne qui porte le focus itinérant quand aucune mission de la liste n'est affichée (sous
   * 1100 px, liste seule) ; à défaut, la première.
   */
  cursor: string | null
  checked: ReadonlySet<string>
  /** Lignes de la requête précédente, affichées atténuées pendant un changement de filtre. */
  stale: boolean
  /** Missions apparues ou modifiées en direct (mise en évidence brève). */
  changed: ReadonlySet<string>
  batchReport: BatchReport | null
  validating: boolean
  onSelect: (slug: string) => void
  onToggle: (slug: string) => void
  onToggleAll: () => void
  onValidateChecked: () => void
  /** Bouton de chaque ligne, pour que la page y place le focus. */
  registerRow: (slug: string, element: HTMLButtonElement | null) => void
}

/**
 * File des missions (SPEC-UX §2, maquettes 02 et 03) : une liste de boutons, la mission affichée
 * marquée `aria-current`. Une case par mission à valider (« Sélectionner : <titre> »), pour la
 * validation en lot. Focus itinérant : seul le bouton de la mission affichée est dans l'ordre de
 * tabulation, J / K et les flèches passent d'une mission à l'autre.
 */
export function MissionList({
  items,
  filter,
  selected,
  cursor,
  checked,
  stale,
  changed,
  batchReport,
  validating,
  onSelect,
  onToggle,
  onToggleAll,
  onValidateChecked,
  registerRow,
}: MissionListProps) {
  const { clock } = useServices()
  const now = clock.now()
  const checkable = items.filter(isCheckable)
  const checkedCount = checkable.filter((mission) => checked.has(mission.slug)).length
  const allChecked = checkable.length > 0 && checkedCount === checkable.length
  const toggleAll = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (toggleAll.current !== null) {
      toggleAll.current.indeterminate = checkedCount > 0 && !allChecked
    }
  }, [checkedCount, allChecked])
  const has = (slug: string | null) => items.some((mission) => mission.slug === slug)
  // Une seule ligne dans l'ordre de tabulation : la mission affichée, sinon le curseur, sinon la première.
  const focusable = has(selected) ? selected : has(cursor) ? cursor : items[0]?.slug

  return (
    <div className={styles.listPane}>
      <div className={cx(styles.listBar, checkedCount > 0 && styles.listBarActive)}>
        {checkable.length > 0 && (
          <input
            ref={toggleAll}
            type="checkbox"
            className={styles.checkbox}
            aria-label="Tout sélectionner"
            checked={allChecked}
            onChange={onToggleAll}
          />
        )}
        {checkedCount > 0 ? (
          <>
            <span className={styles.listBarText}>
              {plural(checkedCount, 'sélectionnée', 'sélectionnées')}
            </span>
            {/* `aria-disabled` : le bouton garde le focus pendant la validation. */}
            <Button
              variant="primary"
              size="sm"
              className={styles.listBarAction}
              aria-disabled={validating ? 'true' : undefined}
              onClick={validating ? undefined : onValidateChecked}
            >
              {validating ? 'Validation…' : 'Valider la sélection'}
            </Button>
          </>
        ) : (
          <span className={styles.listBarText}>Tri : priorité, puis ancienneté</span>
        )}
      </div>
      {batchReport !== null && (
        <div className={cx(styles.batchReport, REPORT_TONES[batchReport.tone])}>
          <p className={styles.batchReportText}>{batchReport.text}</p>
          {batchReport.failures.length > 0 && (
            <ul className={styles.batchFailures}>
              {batchReport.failures.map((failure) => (
                <li key={failure}>{failure}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ul
        aria-label="Missions"
        aria-busy={stale}
        className={cx(styles.list, stale && styles.stale)}
        // La page écoute le clavier : flèches, J / K, X, V, E, Entrée (`missionShortcuts`).
        data-mission-list=""
      >
        {items.map((mission) => {
          const isSelected = mission.slug === selected
          const status = displayStatus(mission)
          const code = codeRefState(mission)
          const isChanged = changed.has(mission.id)
          return (
            <li
              key={mission.id}
              className={cx(
                styles.row,
                isSelected && styles.rowSelected,
                isChanged && styles.changed,
              )}
              data-changed={isChanged ? 'true' : undefined}
            >
              {isCheckable(mission) ? (
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  aria-label={`Sélectionner : ${mission.title}`}
                  checked={checked.has(mission.slug)}
                  // Atteignable au clavier sur la ligne active seulement (X la coche aussi).
                  tabIndex={mission.slug === focusable ? 0 : -1}
                  onChange={() => {
                    onToggle(mission.slug)
                  }}
                />
              ) : (
                <span className={styles.checkboxSpacer} aria-hidden="true" />
              )}
              <button
                ref={(element) => {
                  registerRow(mission.slug, element)
                }}
                type="button"
                className={styles.rowButton}
                aria-current={isSelected ? 'true' : undefined}
                tabIndex={mission.slug === focusable ? 0 : -1}
                data-slug={mission.slug}
                onClick={() => {
                  onSelect(mission.slug)
                }}
              >
                <PriorityBadge priority={mission.priority} />
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{mission.title}</span>
                  <span className={styles.rowMeta}>
                    {TAB_STATUS[filter] !== status && <MissionStatusBadge status={status} />}
                    {[...mission.tags, mission.codeRef.repo, deadlineLabel(mission, now)].join(
                      ' · ',
                    )}
                    {mission.status !== 'draft' && <span> · {statusSubline(mission, now)}</span>}
                    {code.tone === 'warn' && (
                      <span className={styles.warn} title={code.title}>
                        {' '}
                        · code d’origine : {code.label}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function MissionListSkeleton() {
  return (
    <div className={styles.listPane} aria-busy="true" aria-label="Chargement des missions">
      <div className={styles.listBar}>
        <Skeleton width={160} height={12} />
      </div>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className={styles.row} aria-hidden="true">
          <span className={styles.checkboxSpacer} />
          <span className={styles.rowButton}>
            <Skeleton width={26} height={20} />
            <span className={styles.rowText}>
              <Skeleton width="75%" height={12} />
              <Skeleton width="45%" height={10} />
            </span>
          </span>
        </div>
      ))}
    </div>
  )
}
