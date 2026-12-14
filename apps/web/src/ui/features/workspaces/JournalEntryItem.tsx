import { useId, useState } from 'react'

import {
  isSystemAuthor,
  type Workspace,
  type WorkspaceEntry,
} from '@mnemo/domain/workspaces/types.ts'
import { paths } from '../../app/paths.ts'
import { Badge } from '../../components/Badge/Badge.tsx'
import { ButtonLink } from '../../components/Button/ButtonLink.tsx'
import { Tag } from '../../components/Tag/Tag.tsx'
import { cx } from '../../lib/cx.ts'
import { plural } from '../../lib/format.ts'
import {
  authorLines,
  ENTRY_KIND_LABELS,
  entryTone,
  formatElapsed,
  isBlockedWrite,
  proposalFromEntry,
} from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

/**
 * Une entrée du journal, sur une ligne (SPEC-UX §3) : texte sur 2 lignes, déplié au clic ou par
 * Entrée (texte complet, fichiers, « Proposer comme contexte »). Le corps est une DONNÉE non fiable
 * écrite par une session : rendu en texte brut, jamais en Markdown ni en HTML.
 */
export function JournalEntryItem({
  entry,
  workspace,
  now,
  openQuestion,
  onShowQuestion,
}: {
  entry: WorkspaceEntry
  workspace: Workspace
  now: Date
  /** Question encore ouverte : « Voir en haut » mène à son formulaire de réponse. */
  openQuestion: boolean
  onShowQuestion: (seq: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const bodyId = useId()
  const { session, detail } = authorLines(entry.author)
  const blocked = isBlockedWrite(entry)
  const system = isSystemAuthor(entry.author)
  const userName = isSystemAuthor(entry.author) ? detail : entry.author.userName
  return (
    <li
      className={cx(
        styles.entry,
        blocked && styles.entryDanger,
        !blocked && entry.redactions > 0 && styles.entryWarn,
      )}
    >
      <span className={styles.seq}>#{entry.seq}</span>
      <span className={styles.entryKind}>
        <Badge tone={entryTone(entry)}>{ENTRY_KIND_LABELS[entry.kind]}</Badge>
      </span>
      <span className={styles.entryAuthor}>
        <span className={styles.session}>{session}</span>
        <span className={styles.entryUser}> · {userName}</span>
      </span>
      <div className={styles.entryMain}>
        <button
          type="button"
          // Nom court (le corps peut atteindre ENTRY_MAX_LENGTH caractères) ; le texte en description.
          aria-label={`#${String(entry.seq)} ${ENTRY_KIND_LABELS[entry.kind]}, ${session}`}
          aria-describedby={bodyId}
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          className={cx(styles.entryToggle, !expanded && styles.entryClamped)}
          onClick={() => {
            setExpanded((current) => !current)
          }}
        >
          <span id={bodyId}>
            {entry.replyTo !== null && (
              <span className={styles.replyTo}>Réponse à #{entry.replyTo} · </span>
            )}
            {entry.body}
            {entry.redactions > 0 && (
              <span className={styles.redaction}>
                {' '}
                [{plural(entry.redactions, 'secret masqué', 'secrets masqués')} par le scan]
              </span>
            )}
          </span>
        </button>
        {entry.suspicious && (
          <Badge tone="warn" className={styles.suspicious}>
            Instruction suspecte
          </Badge>
        )}
        {openQuestion && (
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => {
              onShowQuestion(entry.seq)
            }}
          >
            Voir en haut<span className={styles.visuallyHidden}> la question #{entry.seq}</span>
          </button>
        )}
        {expanded && (
          <div id={detailsId} className={styles.entryDetails}>
            {!system && <span className={styles.muted}>{detail}</span>}
            {entry.files.length > 0 && (
              <div className={styles.tags}>
                {entry.files.map((file) => (
                  <Tag key={file} name={file} />
                ))}
              </div>
            )}
            {entry.kind === 'decision' && (
              <div>
                <ButtonLink
                  size="sm"
                  to={paths.proposeContext(proposalFromEntry(workspace, entry))}
                >
                  Proposer comme contexte
                </ButtonLink>
              </div>
            )}
          </div>
        )}
      </div>
      <time dateTime={entry.createdAt} className={styles.entryTime}>
        {formatElapsed(entry.createdAt, now)}
      </time>
    </li>
  )
}
