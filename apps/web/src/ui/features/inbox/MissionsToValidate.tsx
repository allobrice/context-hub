import { useEffect, useId, useRef, useState } from 'react'

import type { MissionToValidate } from '../../../application/missions/validateMissions.ts'
import type { MissionSummary } from '@mnemo/domain/missions/types.ts'
import { paths } from '../../app/paths.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { Badge } from '../../components/Badge/Badge.tsx'
import { Button } from '../../components/Button/Button.tsx'
import { ButtonLink } from '../../components/Button/ButtonLink.tsx'
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.tsx'
import { Tag } from '../../components/Tag/Tag.tsx'
import { cx } from '../../lib/cx.ts'
import { failureOf } from '../../lib/errors.ts'
import { plural } from '../../lib/format.ts'
import { PriorityBadge } from '../missions/shared/MissionBadges.tsx'
import { batchValidationSummary, scopeLabel } from '../missions/shared/missionPresentation.ts'
import { useMissionList, useValidateMissions } from '../missions/shared/useMissions.ts'
import { TO_VALIDATE_QUERY } from './useInbox.ts'
import {
  commonBatch,
  compareToValidate,
  INBOX_MISSION_COUNT,
  shownLabel,
  urgencyLabel,
} from './inboxPresentation.ts'
import { InboxSection, SectionError, SectionSkeleton } from './InboxSection.tsx'
import styles from './Inbox.module.scss'

interface Report {
  readonly text: string
  readonly tone: 'ok' | 'warn' | 'danger'
}

/**
 * Missions à valider (SPEC-UX §1) : les 4 plus prioritaires, validation unitaire ou de la sélection,
 * et « Valider le lot (N)… » quand les missions affichées sont d'un même lot : il valide toutes les
 * missions à valider de ce lot (confirmation obligatoire).
 * Chaque validation est gardée (`expectedUpdatedAt`) : une mission modifiée entre-temps reste à revoir.
 */
interface MissionsToValidateProps {
  readonly onAnnounce: (text: string) => void
  /** La section disparaît (plus rien à valider) : le focus va ailleurs sur la page. */
  readonly onFocusLost: () => void
}

/** Demande de focus sur le titre de la section après une validation (objet neuf à chaque fois). */
interface Refocus {
  readonly target: 'heading'
}

export function MissionsToValidate({ onAnnounce, onFocusLost }: MissionsToValidateProps) {
  const { clock } = useServices()
  const query = useMissionList(TO_VALIDATE_QUERY)
  const validate = useValidateMissions()
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [confirmBatch, setConfirmBatch] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [refocus, setRefocus] = useState<Refocus | null>(null)
  const handledRefocus = useRef<Refocus | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const selectAllId = useId()

  // La ligne validée disparaît avec son bouton (et le lot avec « Valider le lot ») : le focus va au
  // titre de la section, ou à la page si la section disparaît. Après la fermeture du dialog : le
  // dialog rend d'abord le focus à son ouvreur (événement `close`, tâche suivante), d'où le délai.
  useEffect(() => {
    if (refocus === null || confirmBatch || handledRefocus.current === refocus) return
    handledRefocus.current = refocus
    const timer = window.setTimeout(() => {
      if (headingRef.current !== null) headingRef.current.focus()
      else onFocusLost()
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [refocus, confirmBatch, onFocusLost])

  if (query.isPending) return <SectionSkeleton title="Missions à valider" />
  if (query.isError) {
    return (
      <SectionError
        title="Missions à valider"
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    )
  }

  const all = [...query.data.items].sort(compareToValidate)
  if (all.length === 0) return null
  const shown = all.slice(0, INBOX_MISSION_COUNT)
  const visibleChecked = shown.filter((mission) => checked.has(mission.slug))
  // Lot des missions affichées : « Valider le lot (N)… » valide toutes celles de ce lot à valider.
  // Un lot d'une seule mission n'a pas de bouton : « Valider » suffit.
  const shownBatch = commonBatch(shown)
  const batchMissions =
    shownBatch === null
      ? []
      : all.filter((mission) => mission.origin.batchId === shownBatch.batchId)
  const batch = batchMissions.length > 1 ? shownBatch : null
  const urgency = urgencyLabel(all, clock.now())
  const pending = validate.isPending

  const run = (missions: readonly MissionSummary[]) => {
    if (pending || missions.length === 0) return
    const items: MissionToValidate[] = missions.map(({ slug, updatedAt }) => ({ slug, updatedAt }))
    setReport(null)
    validate
      .mutateAsync(items)
      .then(({ validated, conflicts, failed }) => {
        const text = batchValidationSummary({
          validated: validated.length,
          conflicts: conflicts.length,
          failed: failed.length,
        })
        const kept = new Set([...conflicts, ...failed.map(({ slug }) => slug)])
        setChecked(kept)
        setReport({ text, tone: kept.size > 0 ? 'warn' : 'ok' })
        const single = missions.length === 1 && validated.length === 1 ? missions[0] : undefined
        onAnnounce(single === undefined ? `${text}.` : `« ${single.title} » validée.`)
        setConfirmBatch(false)
        if (validated.length >= all.length) {
          // La section va disparaître, peut-être avec tout l'accueil (état vide) : son effet ne
          // tournerait pas. Le focus va au titre de la page, après la fermeture éventuelle du dialog.
          window.setTimeout(onFocusLost, 0)
        } else {
          setRefocus({ target: 'heading' })
        }
      })
      .catch((error: unknown) => {
        const text = `Validation interrompue : ${failureOf(error) ?? 'erreur inconnue'}`
        setReport({ text, tone: 'danger' })
        onAnnounce(text)
      })
  }

  const toggle = (slug: string) => {
    setChecked((current) => {
      const next = new Set(current)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }

  return (
    <InboxSection
      title="Missions à valider"
      count={all.length}
      headingRef={headingRef}
      badge={urgency === null ? null : <Badge tone="warn">{urgency}</Badge>}
    >
      <div className={styles.card}>
        <div className={styles.cardBar}>
          <input
            id={selectAllId}
            type="checkbox"
            className={styles.checkbox}
            checked={visibleChecked.length === shown.length}
            ref={(element) => {
              if (element !== null) {
                element.indeterminate =
                  visibleChecked.length > 0 && visibleChecked.length < shown.length
              }
            }}
            onChange={(event) => {
              setChecked(
                event.target.checked ? new Set(shown.map((mission) => mission.slug)) : new Set(),
              )
            }}
          />
          <label htmlFor={selectAllId} className={styles.selectAll}>
            {shown.length === all.length
              ? 'Tout sélectionner'
              : `Sélectionner les ${String(shown.length)} missions affichées`}
          </label>
          {visibleChecked.length > 0 ? (
            <>
              <span className={styles.barText}>
                {plural(visibleChecked.length, 'sélectionnée', 'sélectionnées')}
              </span>
              <Button
                variant="primary"
                aria-disabled={pending}
                onClick={() => {
                  run(visibleChecked)
                }}
              >
                Valider la sélection ({visibleChecked.length})
              </Button>
            </>
          ) : (
            <>
              <span className={styles.barText}>
                {shownLabel(shown, all.length)}
                {batch !== null && (
                  <>
                    {' '}
                    · {batchMissions.length === all.length ? 'toutes' : batchMissions.length} du lot
                    « {batch.label} »
                  </>
                )}
              </span>
              {batch !== null && (
                <Button
                  aria-disabled={pending}
                  onClick={() => {
                    validate.reset()
                    setConfirmBatch(true)
                  }}
                >
                  Valider le lot ({batchMissions.length})…
                </Button>
              )}
            </>
          )}
        </div>
        {report !== null && (
          <p
            className={cx(
              styles.report,
              report.tone === 'warn' && styles.reportWarn,
              report.tone === 'danger' && styles.reportDanger,
            )}
          >
            {report.text}
          </p>
        )}
        <ul aria-label="Missions à valider, les plus prioritaires" className={styles.rows}>
          {shown.map((mission) => (
            <li key={mission.slug} className={styles.row}>
              <input
                type="checkbox"
                className={styles.checkbox}
                aria-label={`Sélectionner : ${mission.title}`}
                checked={checked.has(mission.slug)}
                onChange={() => {
                  toggle(mission.slug)
                }}
              />
              <PriorityBadge priority={mission.priority} />
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>{mission.title}</span>
                <span className={styles.rowMeta}>
                  {mission.tags.map((tag) => (
                    <Tag key={tag} name={tag} />
                  ))}
                  <span>
                    · {scopeLabel(mission.scope).toLowerCase()} · créée par{' '}
                    {mission.origin.session?.sessionLabel ?? mission.origin.createdBy}
                  </span>
                </span>
              </div>
              <div className={styles.rowActions}>
                <ButtonLink
                  to={paths.missions(
                    new URLSearchParams({
                      filter: 'to_validate',
                      mission: mission.slug,
                    }).toString(),
                  )}
                  aria-label={`Aperçu : ${mission.title}`}
                >
                  Aperçu
                </ButtonLink>
                <Button
                  variant="primary"
                  aria-label={`Valider : ${mission.title}`}
                  aria-disabled={pending}
                  onClick={() => {
                    run([mission])
                  }}
                >
                  Valider
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {all.length > shown.length && (
          <ButtonLink
            variant="ghost"
            className={styles.more}
            to={paths.missions('filter=to_validate')}
          >
            Voir les {all.length - shown.length} autres dans Missions{' '}
            <span aria-hidden="true">→</span>
          </ButtonLink>
        )}
      </div>
      {batch !== null && (
        <ConfirmDialog
          open={confirmBatch}
          title={`Valider le lot « ${batch.label} » ?`}
          confirmLabel={`Valider ${plural(batchMissions.length, 'mission', 'missions')}`}
          pending={pending}
          error={failureOf(validate.error)}
          onConfirm={() => {
            run(batchMissions)
          }}
          onCancel={() => {
            setConfirmBatch(false)
          }}
        >
          Les {batchMissions.length} missions à valider de ce lot deviendront prêtes : les sessions
          pourront les prendre. Une mission modifiée depuis son affichage ne sera pas validée et
          restera à revoir.
        </ConfirmDialog>
      )}
    </InboxSection>
  )
}
