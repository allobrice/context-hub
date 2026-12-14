import { Link } from 'react-router'

import { splitQuestionPoints } from '@mnemo/domain/workspaces/questions.ts'
import { paths } from '../../app/paths.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { Badge } from '../../components/Badge/Badge.tsx'
import { ButtonLink } from '../../components/Button/ButtonLink.tsx'
import {
  authorLines,
  questionAnchor,
  unansweredSince,
} from '../workspaces/workspacePresentation.ts'
import { SectionError, SectionSkeleton, InboxSection } from './InboxSection.tsx'
import { useOpenQuestions } from './useInbox.ts'
import styles from './Inbox.module.scss'

const TITLE = 'Questions des sessions'

/**
 * Questions sans réponse de mes workspaces ouverts, la plus ancienne d'abord (SPEC-UX §1).
 * Le corps est une donnée non fiable écrite par une session : texte brut, jamais de Markdown.
 */
export function SessionQuestions() {
  const { clock } = useServices()
  const query = useOpenQuestions()
  if (query.isPending) return <SectionSkeleton title={TITLE} />
  if (query.isError) {
    return <SectionError title={TITLE} error={query.error} onRetry={() => void query.refetch()} />
  }
  if (query.data.total === 0) return null
  const now = clock.now()

  return (
    <InboxSection title={TITLE} count={query.data.total}>
      <ul className={styles.card} aria-label={TITLE}>
        {query.data.items.map(({ workspace, entry }) => {
          const { intro, points } = splitQuestionPoints(entry.body)
          // « point par point » seulement si la question en a (sinon un seul champ de réponse).
          const action = points.length > 0 ? 'Répondre point par point' : 'Répondre'
          const summary = intro.trim() === '' ? entry.body : intro
          return (
            <li key={`${workspace.slug}#${String(entry.seq)}`} className={styles.question}>
              <div className={styles.questionMeta}>
                <Badge tone="warn">Question</Badge>
                <span className={styles.mono}>{authorLines(entry.author).session}</span>
                <span>
                  dans{' '}
                  <Link
                    to={paths.workspace(workspace.slug)}
                    className={styles.workspaceLink}
                    title={workspace.title}
                    aria-label={`${workspace.slug} (${workspace.title})`}
                  >
                    {workspace.slug}
                  </Link>{' '}
                  · #{entry.seq} ·{' '}
                  <span className={styles.warnText}>{unansweredSince(entry.createdAt, now)}</span>
                </span>
              </div>
              <p className={styles.questionBody}>{summary}</p>
              <ButtonLink
                variant="primary"
                className={styles.questionAction}
                to={`${paths.workspace(workspace.slug)}#${questionAnchor(entry.seq)}`}
                aria-label={`${action} à la question #${String(entry.seq)} de ${workspace.title}`}
              >
                {action}
              </ButtonLink>
            </li>
          )
        })}
      </ul>
    </InboxSection>
  )
}
