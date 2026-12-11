import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import type {
  MissionDetail,
  MissionList as MissionListData,
  MissionQueueFilter,
} from '@mnemo/domain/missions/types.ts'

import type { MissionListQuery } from '../../../../application/ports/MissionRepository.ts'
import { paths } from '../../../app/paths.ts'
import { Button } from '../../../components/Button/Button.tsx'
import { ButtonLink } from '../../../components/Button/ButtonLink.tsx'
import { EmptyState } from '../../../components/EmptyState/EmptyState.tsx'
import { LoadErrorState } from '../../../components/LoadErrorState/LoadErrorState.tsx'
import { LiveStatusIndicator } from '../../../app/live/LiveStatusIndicator.tsx'
import { failureOf } from '../../../lib/errors.ts'
import { useMediaQuery } from '../../../lib/useMediaQuery.ts'
import { useRecentlyChanged } from '../../../lib/useRecentlyChanged.ts'
import {
  batchValidationSummary,
  isCheckable,
  missionRowVersion,
} from '../shared/missionPresentation.ts'
import { MissionFormDialog } from '../shared/MissionFormDialog.tsx'
import { useMissionList, usePrefetchMission, useValidateMissions } from '../shared/useMissions.ts'
import { FacetFilter, QueueFilter } from './MissionFilters.tsx'
import { MissionList, MissionListSkeleton, type BatchReport } from './MissionList.tsx'
import { MissionOrigin } from './MissionOrigin.tsx'
import { MissionPreviewPane, type PreviewCommands } from './MissionPreviewPane.tsx'
import {
  DEFAULT_MISSION_QUERY,
  facetOptionText,
  facetValues,
  nextCommand,
  parseMissionParams,
  parseSelectedMission,
  resolveFilter,
  toBatchOptions,
  toggleTag,
  valueOptions,
  writeMissionParams,
  writeSelectedMission,
} from './missionParams.ts'
import {
  isControlTarget,
  isTypingTarget,
  neighbour,
  shortcutFor,
  successor,
} from './missionShortcuts.ts'
import styles from './MissionsPage.module.scss'

/** Sous ce seuil, l'aperçu occupe l'écran à la place de la liste (D5). */
const NARROW_QUERY = '(max-width: 1099px)'

const NOTHING_TO_VALIDATE = 'Plus rien à valider. Les sessions peuvent prendre les missions prêtes.'

const NO_RESULT_MESSAGES: Readonly<Record<MissionQueueFilter, string>> = {
  todo: 'Aucune mission à traiter pour ces filtres.',
  to_validate: NOTHING_TO_VALIDATE,
  ready: 'Aucune mission prête.',
  in_progress: 'Aucune mission en cours.',
  archived: 'Aucune mission archivée.',
  all: 'Aucune mission.',
}

/** La file est vide au sens de la maquette 32 : rien à traiter, sans filtre de tags, repo ou lot. */
function isQueueEmpty(query: MissionListQuery, list: MissionListData): boolean {
  return (
    (query.filter === 'todo' || query.filter === 'to_validate' || query.filter === 'ready') &&
    list.counts.todo === 0 &&
    query.tags.length === 0 &&
    query.repo === null &&
    query.batchId === null
  )
}

/** Slug de la ligne de la liste qui a le focus (bouton ou case), ou null. */
function focusedRow(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  const row = target.closest('li')?.querySelector<HTMLElement>('[data-slug]')
  return row?.dataset.slug ?? null
}

/** Après une action : le focus va à une mission de la liste, au message vide, ou au titre de l'aperçu. */
type FocusTarget =
  | { readonly kind: 'row'; readonly slug: string }
  | { readonly kind: 'empty' }
  | { readonly kind: 'preview'; readonly slug: string }

/**
 * File des missions (SPEC-UX §2, maquettes 02 et 03) : onglets, liste à gauche, aperçu de la
 * mission sélectionnée à droite (plein écran sous 1100 px). Filtres et mission affichée dans l'URL.
 */
export function MissionsPage() {
  const [params, setParams] = useSearchParams()
  const query = parseMissionParams(params)
  // Sans onglet dans l'URL : À valider d'abord, puis l'onglet que les compteurs désignent, retenu
  // pour la visite (pas écrit dans l'URL : une écriture concurrente de `setSearchParams` y
  // écraserait la mission sélectionnée).
  const [defaultTab, setDefaultTab] = useState<MissionQueueFilter | null>(null)
  const filter = query.filter === 'todo' ? (defaultTab ?? 'to_validate') : query.filter
  const listQuery = { ...query, filter }
  const list = useMissionList(listQuery)
  const navigate = useNavigate()
  const isNarrow = useMediaQuery(NARROW_QUERY)
  const [creating, setCreating] = useState(false)
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [batchReport, setBatchReport] = useState<BatchReport | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null)
  // Sous 1100 px, liste seule : ligne qui porte le focus itinérant (aucune mission n'est affichée).
  const [cursor, setCursor] = useState<string | null>(null)
  // `?mission=` absent de la liste au premier chargement (lien périmé) : ignoré, la première s'affiche.
  const [ignoredParam, setIgnoredParam] = useState<string | null>(null)
  const [firstLoadDone, setFirstLoadDone] = useState(false)
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const emptyMessage = useRef<HTMLElement | null>(null)
  const previewTitle = useRef<HTMLHeadingElement | null>(null)
  // Mission dont le titre doit prendre le focus à son montage (détail en cours de chargement, ou
  // URL pas encore à jour : le titre affiché est encore celui de la mission précédente).
  const previewFocusPending = useRef<string | null>(null)
  const attachPreviewTitle = (element: HTMLHeadingElement | null) => {
    previewTitle.current = element
    if (element !== null && element.dataset.slug === previewFocusPending.current) {
      previewFocusPending.current = null
      element.focus()
    }
  }
  const commands = useRef<PreviewCommands | null>(null)
  const validateMany = useValidateMissions()

  // Pendant un changement de filtre, `data` est encore celle de la requête précédente : ni l'état
  // vide ni « aucun résultat » ne sont décidés sur elle.
  const isStale = list.isPlaceholderData
  const counts = list.data?.counts
  // File vide (maquette 32) : l'onglet reste À valider, l'état vide s'affiche sans relecture.
  if (query.filter === 'todo' && defaultTab === null && counts !== undefined && !isStale) {
    setDefaultTab(counts.todo === 0 ? 'to_validate' : resolveFilter('todo', counts))
  }

  const changed = useRecentlyChanged(
    isStale ? undefined : list.data?.items,
    (mission) => mission.id,
    missionRowVersion,
    undefined,
    JSON.stringify(listQuery),
  )
  const items = list.data?.items ?? []
  const slugs = items.map((mission) => mission.slug)
  const param = parseSelectedMission(params)
  if (!firstLoadDone && list.data !== undefined && !isStale) {
    setFirstLoadDone(true)
    if (param !== null && !slugs.includes(param)) setIgnoredParam(param)
  }
  const requested = param !== null && param !== ignoredParam ? param : null
  // Sans mission demandée : la première (desktop), rien sous 1100 px (l'aperçu s'ouvre sur demande).
  // Une mission demandée qui quitte la liste (validée, reprise, modifiée ailleurs) reste affichée,
  // avec un avis : l'aperçu ne bascule jamais en silence sur une mission que l'on n'a pas lue.
  const selected = requested ?? (isNarrow ? null : (slugs[0] ?? null))
  const outOfList =
    selected !== null && !isStale && list.data !== undefined && !slugs.includes(selected)
  // Annoncée une fois par mission sortie de la liste (ajustement d'état au rendu, sans effet).
  const [outOfListAnnounced, setOutOfListAnnounced] = useState<string | null>(null)
  if (outOfList && outOfListAnnounced !== selected) {
    setOutOfListAnnounced(selected)
    setAnnouncement('La mission affichée n’est plus dans cet onglet.')
  }
  const next = selected === null ? null : successor(slugs, selected)
  usePrefetchMission(next === selected ? null : next)
  const isEmpty = list.data !== undefined && !isStale && isQueueEmpty(query, list.data)

  const batchOptions = toBatchOptions(list.data?.facets.batches ?? [], query.batchId)
  const batch = batchOptions.find(({ value }) => value === query.batchId)

  /** Annonce (aria-live) ; un texte identique au précédent est tout de même relu. */
  const announce = (text: string) => {
    setAnnouncement((previous) => (previous === text ? `${text}\u00a0` : text))
  }
  const update = (patch: Partial<MissionListQuery>) => {
    setBatchReport(null)
    setParams(
      (current) => writeSelectedMission(writeMissionParams({ ...query, ...patch }, current), null),
      { replace: true },
    )
  }
  const select = (slug: string | null) => {
    setParams((current) => writeSelectedMission(current, slug), { replace: true })
  }
  const openCreate = () => {
    setCreating(true)
  }
  const toggle = (slug: string) => {
    setChecked((current) => {
      const copy = new Set(current)
      if (!copy.delete(slug)) copy.add(slug)
      return copy
    })
  }
  const checkable = items.filter(isCheckable)
  const toggleAll = () => {
    const all = checkable.every((mission) => checked.has(mission.slug))
    setChecked(new Set(all ? [] : checkable.map((mission) => mission.slug)))
  }

  /** Après validation ou rejet de la mission affichée : la suivante (capturée avant l'action). */
  const moveOn = (following: string | null, message: string) => {
    select(following)
    const title = items.find((mission) => mission.slug === following)?.title
    announce(
      title === undefined ? `${message} ${NOTHING_TO_VALIDATE}` : `${message} Suivante : ${title}`,
    )
    if (following === null) setFocusTarget({ kind: 'empty' })
    else
      setFocusTarget(
        isNarrow ? { kind: 'preview', slug: following } : { kind: 'row', slug: following },
      )
  }
  const onValidated = (detail: MissionDetail, following: string | null) => {
    setChecked((current) => {
      const copy = new Set(current)
      copy.delete(detail.mission.slug)
      return copy
    })
    moveOn(following, 'Mission validée.')
  }

  const validateChecked = () => {
    const targets = checkable
      .filter((mission) => checked.has(mission.slug))
      .map(({ slug, updatedAt }) => ({ slug, updatedAt }))
    validateMany.mutate(targets, {
      onSuccess: (result) => {
        const summary = batchValidationSummary({
          validated: result.validated.length,
          conflicts: result.conflicts.length,
          failed: result.failed.length,
        })
        const titleOf = (slug: string) =>
          items.find((mission) => mission.slug === slug)?.title ?? slug
        setBatchReport({
          text: summary,
          tone: result.conflicts.length + result.failed.length === 0 ? 'ok' : 'warn',
          failures: result.failed.map(
            ({ slug, error }) => `${titleOf(slug)} : ${failureOf(error) ?? 'refusée'}`,
          ),
        })
        announce(summary)
        // Les missions à revoir restent cochées ; la première en conflit est affichée.
        setChecked(new Set([...result.conflicts, ...result.failed.map(({ slug }) => slug)]))
        const review = result.conflicts[0] ?? result.failed[0]?.slug
        if (review !== undefined) {
          select(review)
          setFocusTarget(
            isNarrow ? { kind: 'preview', slug: review } : { kind: 'row', slug: review },
          )
        } else {
          select(null)
          setFocusTarget({ kind: 'empty' })
        }
      },
      onError: (error) => {
        const text = `Validation interrompue : ${failureOf(error) ?? 'erreur inconnue'}`
        setBatchReport({ text, tone: 'danger', failures: [] })
        announce(text)
      },
    })
  }

  const showPreview = selected !== null && items.length > 0
  const showList = !(isNarrow && showPreview)

  // Focus après une action, une fois la liste ou l'aperçu rendus. Une cible absente une fois la
  // liste à jour est abandonnée : elle ne volera pas le focus plus tard, à une mise à jour en direct.
  const slugKey = slugs.join('\n')
  useEffect(() => {
    if (focusTarget === null) return
    const listed = slugKey === '' ? [] : slugKey.split('\n')
    // Cible encore attendue (ligne pas encore montée, liste en cours de relecture) : on attend ;
    // cible disparue d'une liste à jour : abandonnée.
    const settle = (gone: boolean) => {
      if (gone && !isStale) setFocusTarget(null)
    }
    if (focusTarget.kind === 'row') {
      const row = rows.current.get(focusTarget.slug)
      if (row === undefined) {
        settle(!listed.includes(focusTarget.slug))
        return
      }
      row.focus()
    } else if (focusTarget.kind === 'preview') {
      // Pas encore monté : le titre prendra le focus à son montage (`attachPreviewTitle`).
      if (previewTitle.current?.dataset.slug === focusTarget.slug) previewTitle.current.focus()
      else previewFocusPending.current = focusTarget.slug
    } else {
      // Message vide, sinon (onglet « Toutes ») la première mission.
      const first = rows.current.get(listed[0] ?? '')
      const target = emptyMessage.current ?? first
      if (target === undefined) {
        settle(listed.length === 0)
        return
      }
      target.focus()
    }
    setFocusTarget(null)
  }, [focusTarget, slugKey, isStale, showList])

  /** Étroit : « Retour à la liste », le focus revient à la ligne de la mission. */
  const back = () => {
    if (selected !== null) {
      setCursor(selected)
      setFocusTarget({ kind: 'row', slug: selected })
    }
    select(null)
  }

  // Raccourcis (SPEC-UX §2) : écoutés sur la page, ignorés dans un champ, un dialog ou un menu.
  const onShortcut = useRef<(event: KeyboardEvent) => void>(() => undefined)
  const handleShortcut = (event: KeyboardEvent) => {
    const { target } = event
    if (event.defaultPrevented) return
    const within = (selector: string) =>
      target instanceof Element && target.closest(selector) !== null
    const inMissionList = within('[data-mission-list]')
    const command = shortcutFor({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      repeat: event.repeat,
      inZone: within('[data-mission-zone]'),
      inField: isTypingTarget(target),
      onControl: isControlTarget(target),
      onCheckbox: target instanceof HTMLInputElement && target.type === 'checkbox',
      inList: inMissionList,
    })
    if (command === null || items.length === 0) return
    // Sous 1100 px, liste seule : J / K et les flèches déplacent le focus, sans ouvrir l'aperçu.
    const listOnly = isNarrow && selected === null
    const current = listOnly ? (focusedRow(target) ?? cursor) : selected
    switch (command) {
      case 'next':
      case 'previous': {
        const slug = neighbour(slugs, current, command === 'next' ? 1 : -1)
        if (slug === null) return
        event.preventDefault()
        if (listOnly) {
          setCursor(slug)
          rows.current.get(slug)?.focus()
          return
        }
        select(slug)
        // Étroit, aperçu ouvert : le focus reste dans l'aperçu (titre de la nouvelle mission).
        setFocusTarget(isNarrow ? { kind: 'preview', slug } : { kind: 'row', slug })
        return
      }
      case 'toggle': {
        const mission = items.find(({ slug }) => slug === current)
        if (mission === undefined || !isCheckable(mission)) return
        event.preventDefault()
        toggle(mission.slug)
        return
      }
      case 'validate':
        event.preventDefault()
        commands.current?.validate()
        return
      case 'edit':
        event.preventDefault()
        commands.current?.edit()
        return
      case 'open':
        // Étroit, Entrée sur une ligne l'ouvre en aperçu (clic natif).
        if (selected === null || (isNarrow && inMissionList)) return
        event.preventDefault()
        void navigate(paths.mission(selected))
        return
      case 'clear':
        if (checked.size > 0) {
          setChecked(new Set())
          announce('Sélection vidée.')
        } else if (isNarrow && selected !== null) {
          back()
        }
    }
  }
  // Le gestionnaire le plus récent, lu par l'écouteur posé une seule fois.
  useEffect(() => {
    onShortcut.current = handleShortcut
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      onShortcut.current(event)
    }
    document.addEventListener('keydown', listener)
    return () => {
      document.removeEventListener('keydown', listener)
    }
  }, [])

  return (
    <>
      <title>Missions · Mnémosyne</title>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h1 className={styles.title}>Missions</h1>
          <span className={styles.subtitle}>
            Travail à faire, préparé par une session pour une autre. Une mission est prise par une
            seule session, traitée, puis archivée avec son résultat.
          </span>
        </div>
        <code className={styles.snippet} title="Commande Claude Code">
          {nextCommand(query.tags)}
        </code>
        <LiveStatusIndicator />
        <Button variant="primary" icon="plus" onClick={openCreate}>
          Nouvelle mission
        </Button>
      </header>

      {query.batchId !== null && (
        <MissionOrigin
          batchId={query.batchId}
          onPurged={() => {
            update({ batchId: null })
          }}
        />
      )}

      {!isEmpty && showList && (
        <div className={styles.toolbar}>
          <QueueFilter
            value={filter}
            counts={counts}
            onChange={(tab) => {
              setChecked(new Set())
              update({ filter: tab })
            }}
          />
          <FacetFilter
            name="Tags"
            selection="multiple"
            activeValue={query.tags.length > 0 ? query.tags.join(', ') : null}
            options={valueOptions(facetValues(list.data?.facets.tags ?? [], query.tags))}
            isChecked={(tag) => query.tags.includes(tag)}
            onSelect={(tag) => {
              update({ tags: toggleTag(query.tags, tag) })
            }}
            onClear={() => {
              update({ tags: [] })
            }}
          />
          <FacetFilter
            name="Repo"
            selection="single"
            activeValue={query.repo}
            options={valueOptions(
              facetValues(list.data?.facets.repos ?? [], query.repo === null ? [] : [query.repo]),
            )}
            isChecked={(repo) => repo === query.repo}
            onSelect={(repo) => {
              update({ repo: repo === query.repo ? null : repo })
            }}
            onClear={() => {
              update({ repo: null })
            }}
          />
          <FacetFilter
            name="Lot"
            selection="single"
            allLabel="Tous les lots"
            activeValue={batch === undefined ? null : facetOptionText(batch)}
            options={batchOptions}
            isChecked={(batchId) => batchId === query.batchId}
            onSelect={(batchId) => {
              update({ batchId: batchId === query.batchId ? null : batchId })
            }}
            onClear={() => {
              update({ batchId: null })
            }}
          />
        </div>
      )}

      {/* Annonces des validations (SPEC-UX §2) ; pas de role="status" : celui de « En direct ». */}
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      <div className={styles.body}>
        {list.isPending && <MissionListSkeleton />}
        {list.isError && (
          <LoadErrorState
            error={list.error}
            title="Impossible de charger les missions"
            onRetry={() => void list.refetch()}
          >
            Le serveur Mnémosyne n’a pas répondu. Les missions déjà prises par une session
            continuent d’être traitées.
          </LoadErrorState>
        )}
        {list.data &&
          (isEmpty ? (
            // Focusable : après la dernière validation, le focus vient ici (SPEC-UX §2).
            <div
              ref={(element) => {
                emptyMessage.current = element
              }}
              tabIndex={-1}
              className={styles.emptyRegion}
            >
              <EmptyMissions
                onCreate={openCreate}
                archivedHref={
                  list.data.counts.archived > 0
                    ? paths.missions(
                        writeMissionParams(
                          { ...DEFAULT_MISSION_QUERY, filter: 'archived' },
                          params,
                        ).toString(),
                      )
                    : null
                }
              />
            </div>
          ) : items.length === 0 ? (
            !isStale && (
              <p
                ref={(element) => {
                  emptyMessage.current = element
                }}
                tabIndex={-1}
                className={styles.noResult}
              >
                {NO_RESULT_MESSAGES[filter]}
              </p>
            )
          ) : (
            // Zone des raccourcis clavier (liste + aperçu), seule à les écouter (WCAG 2.1.4).
            <div className={styles.split} data-mission-zone="">
              {showList && (
                <MissionList
                  items={items}
                  filter={filter}
                  selected={selected}
                  cursor={cursor}
                  checked={checked}
                  stale={isStale}
                  changed={changed}
                  batchReport={batchReport}
                  validating={validateMany.isPending}
                  onSelect={(slug) => {
                    setBatchReport(null)
                    select(slug)
                    if (isNarrow) setFocusTarget({ kind: 'preview', slug })
                  }}
                  onToggle={toggle}
                  onToggleAll={toggleAll}
                  onValidateChecked={validateChecked}
                  registerRow={(slug, element) => {
                    if (element === null) rows.current.delete(slug)
                    else rows.current.set(slug, element)
                  }}
                />
              )}
              {showPreview && (
                <div className={styles.previewPane}>
                  <MissionPreviewPane
                    slug={selected}
                    next={next === selected ? null : next}
                    outOfList={outOfList}
                    onBack={isNarrow ? back : null}
                    onValidated={onValidated}
                    onRejected={(following) => {
                      moveOn(following, 'Mission rejetée.')
                    }}
                    commandsRef={commands}
                    titleRef={attachPreviewTitle}
                  />
                </div>
              )}
            </div>
          ))}
      </div>

      {creating && (
        <MissionFormDialog
          open
          mode={{ kind: 'create' }}
          onCancel={() => {
            setCreating(false)
          }}
          onSaved={(slug) => {
            setCreating(false)
            void navigate(paths.mission(slug))
          }}
        />
      )}
    </>
  )
}

interface EmptyMissionsProps {
  onCreate: () => void
  /** Lien vers les missions archivées, s'il y en a. */
  archivedHref: string | null
}

/** Maquette 32 : ce qu'est une mission, création et commande du plugin. */
function EmptyMissions({ onCreate, archivedHref }: EmptyMissionsProps) {
  return (
    <EmptyState
      icon="mission"
      title="Aucune mission en attente"
      actions={
        <>
          <Button variant="primary" onClick={onCreate}>
            Nouvelle mission
          </Button>
          {archivedHref !== null && (
            <ButtonLink to={archivedHref}>Voir les missions archivées</ButtonLink>
          )}
        </>
      }
    >
      Une session qui identifie du travail à faire plus tard (axes d’un audit, dette repérée, suite
      d’une tâche) le consigne en mission : un prompt autonome, rattaché au code de départ. Une
      autre session la prend avec <code className={styles.inlineCode}>/mnemo:next</code>, la traite,
      puis enregistre son résultat.
    </EmptyState>
  )
}
