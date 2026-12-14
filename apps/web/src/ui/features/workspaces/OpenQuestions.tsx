import { useId, useRef, useState } from 'react'

import { scanContent } from '@mnemo/domain/context/scan.ts'
import {
  formatPointAnswers,
  RESOLVED_WITHOUT_ANSWER,
  splitQuestionPoints,
} from '@mnemo/domain/workspaces/questions.ts'
import { ENTRY_MAX_LENGTH, type WorkspaceEntry } from '@mnemo/domain/workspaces/types.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { Badge } from '../../components/Badge/Badge.tsx'
import { Button } from '../../components/Button/Button.tsx'
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.tsx'
import { Tag } from '../../components/Tag/Tag.tsx'
import { failureOf } from '../../lib/errors.ts'
import { plural } from '../../lib/format.ts'
import { usePostEntry } from './useWorkspaces.ts'
import {
  authorLines,
  formatElapsed,
  questionAnchor,
  unansweredLabel,
} from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

export type AnswerKind = 'decision' | 'resolved'

interface OpenQuestionsProps {
  slug: string
  questions: readonly WorkspaceEntry[]
  resolvedCount: number
  /** Workspace ouvert : on peut répondre. Fermé : lecture seule. */
  answerable: boolean
  onAnswered: (seq: number, kind: AnswerKind) => void
  onShowResolved: () => void
}

/**
 * Questions sans réponse, en tête du workspace (SPEC-UX §3, maquette 04). Le corps d'une question
 * est une DONNÉE non fiable écrite par une session : rendu en texte brut.
 */
export function OpenQuestions({
  slug,
  questions,
  resolvedCount,
  answerable,
  onAnswered,
  onShowResolved,
}: OpenQuestionsProps) {
  const { clock } = useServices()
  const headingId = useId()
  const oldest = questions[0]
  if (oldest === undefined) return null
  const now = clock.now()
  return (
    <section aria-labelledby={headingId} className={styles.questions}>
      <div className={styles.questionsHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Questions ouvertes
        </h2>
        <Badge tone="warn">{unansweredLabel(questions.length, oldest.createdAt, now)}</Badge>
        {resolvedCount > 0 && (
          <button type="button" className={styles.linkButton} onClick={onShowResolved}>
            {plural(resolvedCount, 'question résolue', 'questions résolues')}
          </button>
        )}
      </div>
      {questions.map((question) => (
        <QuestionCard
          key={question.seq}
          slug={slug}
          question={question}
          now={now}
          answerable={answerable}
          onAnswered={onAnswered}
        />
      ))}
    </section>
  )
}

function QuestionCard({
  slug,
  question,
  now,
  answerable,
  onAnswered,
}: {
  slug: string
  question: WorkspaceEntry
  now: Date
  answerable: boolean
  onAnswered: (seq: number, kind: AnswerKind) => void
}) {
  const { intro, points } = splitQuestionPoints(question.body)
  const { session, detail } = authorLines(question.author)
  const titleId = useId()
  return (
    <article
      id={questionAnchor(question.seq)}
      tabIndex={-1}
      aria-labelledby={titleId}
      className={styles.question}
    >
      <div className={styles.questionHead}>
        <h3 id={titleId} className={styles.questionSeq}>
          #{question.seq}
          <span className={styles.visuallyHidden}>, question de {session}</span>
        </h3>
        <span className={styles.session} aria-hidden="true">
          {session}
        </span>
        <span className={styles.muted}>
          {detail} ·{' '}
          <time dateTime={question.createdAt}>{formatElapsed(question.createdAt, now)}</time>
        </span>
        {question.files.map((file) => (
          <Tag key={file} name={file} />
        ))}
      </div>
      {intro !== '' && <p className={styles.questionIntro}>{intro}</p>}
      {answerable ? (
        <AnswerForm slug={slug} seq={question.seq} points={points} onAnswered={onAnswered} />
      ) : (
        points.length > 0 && (
          <ol className={styles.points}>
            {points.map((point) => (
              <li key={point.n} className={styles.point}>
                <span className={styles.pointNumber}>{point.n}.</span>
                <span className={styles.pointText}>{point.text}</span>
              </li>
            ))}
          </ol>
        )
      )}
    </article>
  )
}

function AnswerForm({
  slug,
  seq,
  points,
  onAnswered,
}: {
  slug: string
  seq: number
  points: readonly { readonly n: number; readonly text: string }[]
  onAnswered: (seq: number, kind: AnswerKind) => void
}) {
  const post = usePostEntry(slug)
  const [answers, setAnswers] = useState<readonly string[]>(() =>
    points.length > 0 ? points.map(() => '') : [''],
  )
  // Publication refusée avant envoi : réponse vide, ou réponses assemblées trop longues (chaque
  // champ est borné, mais `formatPointAnswers` les concatène).
  const [problem, setProblem] = useState<'missing' | 'too-long' | null>(null)
  const [confirmResolve, setConfirmResolve] = useState(false)
  const fields = useRef<(HTMLInputElement | null)[]>([])
  const firstField = useRef<HTMLElement | null>(null)
  const attachFirst = (element: HTMLElement | null) => {
    firstField.current = element
  }
  const baseId = useId()
  const errorId = `${baseId}-error`
  const hintId = `${baseId}-hint`
  const hasSecret = answers.some((answer) =>
    scanContent(answer).some((finding) => finding.kind === 'secret'),
  )

  const setAnswer = (index: number, value: string) => {
    setAnswers((current) => current.map((answer, i) => (i === index ? value : answer)))
    setProblem(null)
  }

  const body =
    points.length > 0
      ? formatPointAnswers(points, answers)
      : (answers[0] ?? '').trim() === ''
        ? null
        : (answers[0] ?? '').trim()

  const publish = (kind: AnswerKind) => {
    if (post.isPending) return
    const entry =
      kind === 'decision'
        ? body === null
          ? null
          : { kind: 'decision' as const, body, replyTo: seq }
        : { kind: 'note' as const, body: RESOLVED_WITHOUT_ANSWER, replyTo: seq }
    if (entry === null || entry.body.length > ENTRY_MAX_LENGTH) {
      setProblem(entry === null ? 'missing' : 'too-long')
      firstField.current?.focus()
      return
    }
    post
      .mutateAsync(entry)
      .then(() => {
        setConfirmResolve(false)
        onAnswered(seq, kind)
      })
      .catch(() => undefined)
  }

  const describedBy = (pointId: string | null) =>
    [pointId, problem === null ? null : errorId, hintId].filter((id) => id !== null).join(' ')
  return (
    <form
      aria-label={`Répondre à la question #${seq}`}
      className={styles.answerForm}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        publish('decision')
      }}
    >
      {points.length > 0 ? (
        <ol className={styles.points}>
          {points.map((point, index) => {
            const id = `${baseId}-${point.n}`
            return (
              <li key={point.n} className={styles.point}>
                <span className={styles.pointNumber} aria-hidden="true">
                  {point.n}.
                </span>
                <div className={styles.pointBody}>
                  <span id={`${id}-text`} className={styles.pointText}>
                    {point.text}
                  </span>
                  <label htmlFor={id} className={styles.pointLabel}>
                    Réponse au point {point.n}
                  </label>
                  <input
                    id={id}
                    ref={(element) => {
                      fields.current[index] = element
                      if (index === 0) attachFirst(element)
                    }}
                    className={styles.answerInput}
                    maxLength={ENTRY_MAX_LENGTH}
                    placeholder="Réponse…"
                    aria-describedby={describedBy(`${id}-text`)}
                    enterKeyHint="next"
                    // Entrée passe au point suivant ; seul le bouton publie (une décision ne se
                    // retire pas, les points vides seraient omis sans le vouloir).
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      event.preventDefault()
                      fields.current[index + 1]?.focus()
                    }}
                    value={answers[index] ?? ''}
                    onChange={(event) => {
                      setAnswer(index, event.target.value)
                    }}
                  />
                </div>
              </li>
            )
          })}
        </ol>
      ) : (
        <div className={styles.pointBody}>
          <label htmlFor={`${baseId}-single`} className={styles.pointLabel}>
            Réponse
          </label>
          <textarea
            id={`${baseId}-single`}
            ref={attachFirst}
            rows={3}
            className={styles.textarea}
            maxLength={ENTRY_MAX_LENGTH}
            aria-describedby={describedBy(null)}
            value={answers[0] ?? ''}
            onChange={(event) => {
              setAnswer(0, event.target.value)
            }}
          />
        </div>
      )}
      {problem !== null && (
        <p id={errorId} role="alert" className={styles.inlineError}>
          {problem === 'too-long'
            ? `Réponse trop longue : ${String(body?.length ?? 0)} caractères, ${String(ENTRY_MAX_LENGTH)} au plus. Raccourcissez un point.`
            : points.length > 0
              ? 'Répondez à au moins un point avant de publier.'
              : 'Écrivez une réponse avant de publier.'}
        </p>
      )}
      {post.isError && !confirmResolve && (
        <p role="alert" className={styles.inlineError}>
          {failureOf(post.error)}
        </p>
      )}
      <div className={styles.answerBar}>
        <span id={hintId} aria-live="polite" className={styles.composerHintVisible}>
          {hasSecret
            ? 'Un secret a été détecté : le serveur le masquera.'
            : 'Les points sans réponse sont omis. Scan des secrets avant envoi.'}
        </span>
        <Button
          aria-disabled={post.isPending}
          onClick={() => {
            post.reset()
            setConfirmResolve(true)
          }}
        >
          Marquer résolue sans répondre
        </Button>
        <Button type="submit" variant="primary" aria-disabled={post.isPending}>
          Publier comme Décision
        </Button>
      </div>
      <ConfirmDialog
        open={confirmResolve}
        title={`Marquer la question #${seq} résolue ?`}
        confirmLabel="Marquer résolue"
        pending={post.isPending}
        error={failureOf(post.error)}
        onConfirm={() => {
          publish('resolved')
        }}
        onCancel={() => {
          post.reset()
          setConfirmResolve(false)
        }}
      >
        Une note « {RESOLVED_WITHOUT_ANSWER} » sera publiée en réponse à #{seq}. Les sessions
        verront la question close, sans réponse à ses points.
      </ConfirmDialog>
    </form>
  )
}
