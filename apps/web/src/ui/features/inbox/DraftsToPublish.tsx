import { paths } from '../../app/paths.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { ButtonLink } from '../../components/Button/ButtonLink.tsx'
import { formatRelativeDate } from '../../lib/format.ts'
import { BLOCKER_LABELS, draftBlockers } from './inboxPresentation.ts'
import { InboxSection, SectionError, SectionSkeleton } from './InboxSection.tsx'
import { useMyDrafts } from './useInbox.ts'
import styles from './Inbox.module.scss'

const TITLE = 'Brouillons à publier'

/** Mes brouillons et ce qui bloque leur publication ; « Reprendre » rouvre l'éditeur (SPEC-UX §1). */
export function DraftsToPublish() {
  const { clock, drafts } = useServices()
  const query = useMyDrafts()
  if (query.isPending) return <SectionSkeleton title={TITLE} />
  if (query.isError) {
    return <SectionError title={TITLE} error={query.error} onRetry={() => void query.refetch()} />
  }
  if (query.data.length === 0) return null
  const now = clock.now()

  return (
    <InboxSection title={TITLE} count={query.data.length}>
      <ul className={styles.card} aria-label={TITLE}>
        {query.data.map((draft) => {
          const blockers = draftBlockers(draft, drafts.load(draft.id))
          const meta = [
            `v${String(draft.version)}`,
            draft.description,
            formatRelativeDate(draft.updatedAt, now),
          ]
            .filter((part) => part.trim() !== '')
            .join(' · ')
          return (
            <li key={draft.id} className={styles.row}>
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>{draft.title}</span>
                <span className={styles.rowMeta}>{meta}</span>
              </div>
              {blockers.length > 0 && (
                <span className={styles.warnText}>
                  {blockers.map((blocker) => BLOCKER_LABELS[blocker]).join(' · ')}
                </span>
              )}
              <ButtonLink
                className={styles.rowActions}
                to={paths.editContext(draft.id)}
                aria-label={`Reprendre : ${draft.title}`}
              >
                Reprendre
              </ButtonLink>
            </li>
          )
        })}
      </ul>
    </InboxSection>
  )
}
