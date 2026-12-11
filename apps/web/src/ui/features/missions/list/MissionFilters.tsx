import { useRef, type KeyboardEvent, type ReactNode } from 'react'

import type { MissionFilterCounts, MissionQueueFilter } from '@mnemo/domain/missions/types.ts'

import { Icon } from '../../../components/Icon/Icon.tsx'
import { Menu, type MenuItem, type MenuSelection } from '../../../components/Menu/Menu.tsx'
import { rovingIndex } from '../../../lib/rovingIndex.ts'
import { MISSION_FILTER_LABELS } from '../shared/missionPresentation.ts'
import { cx } from '../../../lib/cx.ts'
import { facetOptionText, MISSION_TABS, type FacetOption } from './missionParams.ts'
import styles from './MissionsPage.module.scss'

interface QueueFilterProps {
  value: MissionQueueFilter
  /** Compteurs de la liste ; absents pendant le chargement. */
  counts: MissionFilterCounts | undefined
  onChange: (filter: MissionQueueFilter) => void
}

/**
 * Onglets À valider / Prêtes / En cours / Archivées / Toutes, avec compteurs (SPEC-UX §2). À valider
 * est mis en avant (warn) tant qu'il reste quelque chose à valider.
 * Même comportement que `Segmented` (radiogroup, focus itinérant), dont le libellé n'accepte pas de
 * compteur stylé.
 */
export function QueueFilter({ value, counts, onChange }: QueueFilterProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const target = rovingIndex(event.key, index, MISSION_TABS.length, 'both')
    const filter = target === null ? undefined : MISSION_TABS[target]
    if (target === null || filter === undefined) return
    event.preventDefault()
    onChange(filter)
    buttons.current[target]?.focus()
  }

  return (
    <div role="radiogroup" aria-label="Filtrer par statut" className={styles.segmented}>
      {MISSION_TABS.map((filter, index) => {
        const checked = filter === value
        return (
          <button
            key={filter}
            ref={(element) => {
              buttons.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={cx(
              styles.segment,
              filter === 'to_validate' && (counts?.to_validate ?? 0) > 0 && styles.segmentWarn,
            )}
            onClick={() => {
              onChange(filter)
            }}
            onKeyDown={(event) => {
              handleKeyDown(event, index)
            }}
          >
            {MISSION_FILTER_LABELS[filter]}
            {/* Emplacement toujours rendu : l'arrivée des compteurs n'élargit pas les segments. */}
            <span className={styles.segmentCount} aria-hidden={counts === undefined}>
              {counts?.[filter]}
            </span>
          </button>
        )
      })}
    </div>
  )
}

interface FacetFilterProps {
  /** Nom du filtre (« Tags », « Repo », « Lot »). */
  name: string
  /** Valeur affichée quand le filtre est actif, null sinon. */
  activeValue: string | null
  selection: MenuSelection
  options: readonly FacetOption[]
  isChecked: (value: string) => boolean
  onSelect: (value: string) => void
  onClear: () => void
  /** Première entrée qui retire le filtre (« Tous les lots »), cochée quand il est inactif. */
  allLabel?: string
}

/** Filtre par menu ; actif, il devient une chip accent avec une croix (« Tags : perf × »). */
export function FacetFilter({
  name,
  activeValue,
  selection,
  options,
  isChecked,
  onSelect,
  onClear,
  allLabel,
}: FacetFilterProps) {
  const valueItems: MenuItem[] =
    options.length === 0
      ? [{ id: 'none', label: 'Aucune valeur', disabled: true, onSelect: () => undefined }]
      : options.map((option) => ({
          id: `value:${option.value}`,
          label: option.label,
          title: facetOptionText(option),
          ...(option.meta === undefined
            ? {}
            : { meta: option.meta, accessibleLabel: facetOptionText(option) }),
          checked: isChecked(option.value),
          onSelect: () => {
            onSelect(option.value)
          },
        }))
  const items: MenuItem[] =
    allLabel === undefined
      ? valueItems
      : [
          { id: 'all', label: allLabel, checked: activeValue === null, onSelect: onClear },
          ...valueItems,
        ]
  const menu = (trigger: ReactNode, className?: string) => (
    <Menu
      label={`Filtrer par ${name.toLowerCase()}`}
      selection={selection}
      trigger={trigger}
      triggerClassName={className}
      items={items}
      align="start"
    />
  )
  if (activeValue === null) return menu(name)
  const active = `${name} : ${activeValue}`
  return (
    <span className={styles.chip}>
      {menu(
        <span className={styles.chipText} title={active}>
          {active}
        </span>,
        styles.chipTrigger,
      )}
      <button
        type="button"
        className={styles.chipClear}
        aria-label={`Retirer le filtre ${name}`}
        onClick={onClear}
      >
        <Icon name="x" size={14} />
      </button>
    </span>
  )
}
