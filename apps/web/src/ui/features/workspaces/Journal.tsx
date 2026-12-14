import { useId, useRef, useState, type Ref } from 'react'
import { useSearchParams } from 'react-router'

import { scanContent } from '@mnemo/domain/context/scan.ts'
import { ENTRY_MAX_LENGTH, type WorkspaceDetail } from '@mnemo/domain/workspaces/types.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { useWorkspaceOverview } from '../../app/queries.ts'
import { Button } from '../../components/Button/Button.tsx'
import { LiveIndicator } from '../../components/LiveIndicator/LiveIndicator.tsx'
import { Segmented } from '../../components/Segmented/Segmented.tsx'
import { Skeleton } from '../../components/Skeleton/Skeleton.tsx'
import { useNow } from '../../hooks/useNow.ts'
import { cx } from '../../lib/cx.ts'
import { failureOf } from '../../lib/errors.ts'
import { plural } from '../../lib/format.ts'
import { rovingIndex } from '../../lib/rovingIndex.ts'
import { JournalEntryItem } from './JournalEntryItem.tsx'
import { olderRangeLabel } from './journal.ts'
import { useLiveConnected } from '../../app/live/useLiveUpdates.ts'
import { useLastSync, usePostEntry, type useJournal } from './useWorkspaces.ts'
import {
  COMPOSER_KINDS,
  ENTRY_KIND_LABELS,
  isInJournalView,
  JOURNAL_VIEWS,
  journalViewCount,
  type ComposerKind,
  type JournalChip,
  type JournalView,
} from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

type JournalHook = ReturnType<typeof useJournal>

const RELATIVE_TIME_REFRESH_MS = 30_000
const SYSTEM_PARAM = 'system'

const EMPTY_MESSAGES: Readonly<Record<JournalView, string>> = {
  exchanges: 'Aucun échange pour l’instant.',
  decision: 'Aucune décision parmi les entrées chargées.',
  question: 'Aucune question parmi les entrées chargées.',
  resolved: 'Aucune question résolue parmi les entrées chargées.',
}

interface JournalProps {
  detail: WorkspaceDetail
  journal: JournalHook
  view: JournalView
  onViewChange: (view: JournalView) => void
  /** Titre « Journal », focalisé par « N questions résolues ». */
  headingRef: Ref<HTMLHeadingElement>
  onShowQuestion: (seq: number) => void
  /** Annonce `aria-live` de la page (publication réussie). */
  onAnnounce: (text: string) => void
}

/** Puces du journal : choix exclusif (radiogroup), focus itinérant comme `Segmented`. */
function JournalChips({
  view,
  detail,
  onViewChange,
}: Pick<JournalProps, 'view' | 'detail' | 'onViewChange'>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const checkedOf = (value: JournalChip) =>
    view === value || (value === 'question' && view === 'resolved')

  const choose = (index: number) => {
    const chip = JOURNAL_VIEWS[index]
    if (chip === undefined) return
    onViewChange(chip.value)
    buttons.current[index]?.focus()
  }

  return (
    <div role="radiogroup" aria-label="Filtrer le journal" className={styles.chips}>
      {JOURNAL_VIEWS.map(({ value, label }, index) => {
        const checked = checkedOf(value)
        return (
          <button
            key={value}
            ref={(element) => {
              buttons.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={cx(styles.chip, checked && styles.chipOn)}
            onClick={() => {
              onViewChange(value)
            }}
            onKeyDown={(event) => {
              const target = rovingIndex(event.key, index, JOURNAL_VIEWS.length, 'both')
              if (target === null) return
              event.preventDefault()
              choose(target)
            }}
          >
            {label}{' '}
            <span className={styles.chipCount}>
              · {journalViewCount(value, detail.entryCounts)}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * Journal compact (SPEC-UX §3, maquette 04) : puces Échanges / Décisions / Questions, système masqué
 * par défaut (`?system=1`), composeur sur une ligne, une ligne par entrée, pagination.
 */
export function Journal({
  detail,
  journal,
  view,
  onViewChange,
  headingRef,
  onShowQuestion,
  onAnnounce,
}: JournalProps) {
  const { clock } = useServices()
  const [params, setParams] = useSearchParams()
  const showSystem = params.get(SYSTEM_PARAM) === '1'
  const open = detail.workspace.status === 'open'
  const data = journal.journal.data
  const openSeqs = new Set(detail.openQuestions.map((question) => question.seq))
  const entries =
    data?.entries.filter((entry) =>
      isInJournalView(entry, view, showSystem, {
        open: openSeqs,
        knownSeq: detail.entryCount,
      }),
    ) ?? []
  const older = data ? olderRangeLabel(data) : null
  const headingId = useId()
  const systemId = useId()
  const systemHintId = useId()
  // Le système ne s'affiche que parmi les échanges ; la case reste focalisable et dit pourquoi.
  const systemLocked = view !== 'exchanges'
  const systemCount = detail.entryCounts.system
  // Heures relatives (« il y a 40 s ») : un rendu du journal toutes les 30 s, pas à chaque polling.
  useNow(RELATIVE_TIME_REFRESH_MS)
  const now = clock.now()

  const setShowSystem = (show: boolean) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (show) next.set(SYSTEM_PARAM, '1')
        else next.delete(SYSTEM_PARAM)
        return next
      },
      { replace: true },
    )
  }

  return (
    <section aria-labelledby={headingId} className={styles.journal}>
      <div className={styles.journalBar}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.sectionTitle}>
          Journal
        </h2>
        <JournalChips view={view} detail={detail} onViewChange={onViewChange} />
        {open ? (
          <JournalLiveIndicator slug={detail.workspace.slug} failed={journal.syncFailed} />
        ) : (
          <span className={styles.live}>Archivé</span>
        )}
        <span className={styles.systemToggle}>
          <input
            id={systemId}
            type="checkbox"
            checked={showSystem}
            aria-disabled={systemLocked || undefined}
            aria-describedby={systemLocked ? systemHintId : undefined}
            onChange={(event) => {
              if (!systemLocked) setShowSystem(event.target.checked)
            }}
          />
          <label htmlFor={systemId}>Afficher le système ({systemCount})</label>
          {systemLocked && (
            <span id={systemHintId} className="visually-hidden">
              Disponible dans la vue Échanges.
            </span>
          )}
        </span>
      </div>

      {view === 'resolved' && (
        <p className={styles.muted}>
          Questions résolues seulement.{' '}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => {
              onViewChange('question')
            }}
          >
            Voir toutes les questions
          </button>
        </p>
      )}
      <div className={styles.journalPanel}>
        {open && <Composer slug={detail.workspace.slug} onPublished={onAnnounce} />}

        {journal.journal.isPending && <JournalSkeleton />}
        {journal.journal.isError && (
          <p role="alert" className={cx(styles.inlineError, styles.journalNote)}>
            {failureOf(journal.journal.error)}
          </p>
        )}
        {data &&
          (entries.length === 0 ? (
            <p className={cx(styles.muted, styles.journalNote)}>{EMPTY_MESSAGES[view]}</p>
          ) : (
            <ol
              aria-label="Entrées du journal, de la plus récente à la plus ancienne"
              className={styles.entries}
            >
              {entries.map((entry) => (
                <JournalEntryItem
                  key={entry.seq}
                  entry={entry}
                  workspace={detail.workspace}
                  now={now}
                  openQuestion={open && openSeqs.has(entry.seq)}
                  onShowQuestion={onShowQuestion}
                />
              ))}
            </ol>
          ))}
        {data && view === 'exchanges' && !showSystem && systemCount > 0 && (
          <p className={cx(styles.muted, styles.journalNote)}>
            Une ligne par entrée, le texte complet au clic.{' '}
            {plural(systemCount, 'entrée système masquée', 'entrées système masquées')} : cochez «
            Afficher le système » pour les voir.
          </p>
        )}
      </div>
      {older !== null && (
        <Button
          size="sm"
          className={styles.loadOlder}
          aria-disabled={journal.loadOlder.isPending}
          onClick={() => {
            if (!journal.loadOlder.isPending) journal.loadOlder.mutate()
          }}
        >
          Charger les entrées précédentes ({older})
        </Button>
      )}
    </section>
  )
}

/**
 * Flux ouvert : « En direct », sans âge (le cache ne se rafraîchit que sur événement, l'âge
 * vieillirait à tort). Flux coupé (repli sur le polling) : « En direct · mis à jour il y a N s ».
 * Seul ce composant se re-rend chaque seconde.
 */
function JournalLiveIndicator({ slug, failed }: { slug: string; failed: boolean }) {
  const now = useNow(1000)
  const lastSyncAt = useLastSync(slug)
  const connected = useLiveConnected()
  const seconds = lastSyncAt === 0 ? 0 : Math.max(0, Math.floor((now - lastSyncAt) / 1000))
  return <LiveIndicator connected={connected} failed={failed} secondsAgo={seconds} />
}

/** Message humain sur une ligne, publié comme `<utilisateur> · ui` ; le serveur le scanne. */
function Composer({
  slug,
  onPublished,
}: {
  slug: string
  onPublished: (announcement: string) => void
}) {
  const post = usePostEntry(slug)
  const userName = useWorkspaceOverview().data?.currentUser.name ?? ''
  const [body, setBody] = useState('')
  const [kind, setKind] = useState<ComposerKind>('note')
  const ids = { body: useId(), hint: useId(), empty: useId() }
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // Publier à vide reste cliquable (SPEC-UX §4.1, comme l'éditeur) : le clic dit ce qui manque.
  const [emptyTried, setEmptyTried] = useState(false)
  const hasSecret = scanContent(body).some((finding) => finding.kind === 'secret')
  const empty = body.trim() === ''

  return (
    <form
      aria-label="Publier dans le journal"
      className={styles.composer}
      onSubmit={(event) => {
        event.preventDefault()
        if (post.isPending) return
        if (empty) {
          setEmptyTried(true)
          inputRef.current?.focus()
          return
        }
        post
          .mutateAsync({ kind, body })
          .then((entry) => {
            setBody('')
            onPublished(`${ENTRY_KIND_LABELS[entry.kind]} publiée (#${entry.seq}).`)
          })
          .catch(() => undefined)
      }}
    >
      <div className={styles.composerLine}>
        <label htmlFor={ids.body} className={styles.visuallyHidden}>
          Message
        </label>
        <textarea
          id={ids.body}
          className={styles.composerInput}
          rows={1}
          maxLength={ENTRY_MAX_LENGTH}
          placeholder="Écrire aux sessions…"
          ref={inputRef}
          aria-describedby={emptyTried && empty ? `${ids.empty} ${ids.hint}` : ids.hint}
          aria-invalid={emptyTried && empty ? true : undefined}
          value={body}
          onChange={(event) => {
            setBody(event.target.value)
            setEmptyTried(false)
          }}
        />
        <Segmented
          label="Type"
          size="sm"
          tone="accent"
          options={COMPOSER_KINDS}
          value={kind}
          onChange={setKind}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          aria-disabled={post.isPending || undefined}
        >
          Publier
        </Button>
      </div>
      <p id={ids.hint} className={styles.composerHint}>
        Publié en tant que <span className={styles.mono}>{userName.toLowerCase()} · ui</span> · scan
        des secrets avant envoi.
      </p>
      <p role="status" className={styles.composerHintVisible}>
        {hasSecret ? 'Un secret a été détecté : le serveur le masquera.' : ''}
      </p>
      {emptyTried && empty && (
        <p id={ids.empty} role="alert" className={styles.inlineError}>
          Écrivez un message avant de publier.
        </p>
      )}
      {post.isError && (
        <p role="alert" className={styles.inlineError}>
          {failureOf(post.error)}
        </p>
      )}
    </form>
  )
}

function JournalSkeleton() {
  return (
    <div className={styles.entries} aria-busy="true" aria-label="Chargement du journal">
      {[0, 1, 2].map((index) => (
        <div key={index} className={styles.entry} aria-hidden="true">
          <Skeleton width={28} height={10} />
          <Skeleton width={60} height={12} />
          <Skeleton width={80} height={12} />
          <Skeleton width="90%" height={12} />
        </div>
      ))}
    </div>
  )
}
