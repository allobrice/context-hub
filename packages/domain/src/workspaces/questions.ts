/**
 * Questions ouvertes d'un workspace (SPEC-UX §3) : une question est **ouverte** tant qu'aucune entrée
 * du même workspace n'y répond (`replyTo`). L'état est dérivé ici, jamais stocké.
 *
 * Le corps d'une question est une donnée non fiable : le découpage en points est linéaire, caractère
 * par caractère, sans expression régulière.
 */
import type { WorkspaceRuleViolation } from '../shared/errors.ts'
import {
  REPLY_ENTRY_KINDS,
  type AuthoredEntryKind,
  type ReplyEntryKind,
  type WorkspaceEntry,
} from './types.ts'

/** `seq` des questions auxquelles au moins une entrée répond. */
export function answeredSeqs(entries: Iterable<Pick<WorkspaceEntry, 'replyTo'>>): Set<number> {
  const answered = new Set<number>()
  for (const { replyTo } of entries) if (replyTo !== null) answered.add(replyTo)
  return answered
}

/** Questions sans réponse, la plus ancienne d'abord (`seq` croissant). */
export function openQuestions<T extends Pick<WorkspaceEntry, 'kind' | 'seq'>>(
  entries: Iterable<T>,
  answered: ReadonlySet<number>,
): T[] {
  return [...entries]
    .filter((entry) => entry.kind === 'question' && !answered.has(entry.seq))
    .sort((a, b) => a.seq - b.seq)
}

/**
 * Ordre de l'accueil : la plus ancienne d'abord ; à égalité, par workspace puis `seq` (ordre stable,
 * le même côté serveur et en démo).
 */
export function compareOpenQuestions(
  a: Pick<WorkspaceEntry, 'createdAt' | 'workspaceId' | 'seq'>,
  b: Pick<WorkspaceEntry, 'createdAt' | 'workspaceId' | 'seq'>,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  if (a.workspaceId !== b.workspaceId) return a.workspaceId < b.workspaceId ? -1 : 1
  return a.seq - b.seq
}

export function isReplyKind(kind: AuthoredEntryKind): kind is ReplyEntryKind {
  return REPLY_ENTRY_KINDS.some((replyKind) => replyKind === kind)
}

/**
 * Revue d'une réponse avant écriture : `replyTo` n'est permis qu'à une note ou une décision, et doit
 * désigner une question du même workspace (`target` : l'entrée de ce `seq` dans CE workspace, ou null).
 * Rend la violation, ou null si l'entrée peut être écrite.
 */
export function reviewReply(
  kind: AuthoredEntryKind,
  replyTo: number | null,
  target: Pick<WorkspaceEntry, 'kind'> | null,
): WorkspaceRuleViolation | null {
  if (replyTo === null) return null
  if (!isReplyKind(kind)) return 'reply-not-allowed'
  if (target === null) return 'unknown-entry'
  if (target.kind !== 'question') return 'reply-not-a-question'
  return null
}

// ── Réponse point par point ──────────────────────────────────────────────────

export interface QuestionPoint {
  /** Numéro tel qu'écrit dans la question (peut sauter des valeurs). */
  readonly n: number
  readonly text: string
}

export interface QuestionPoints {
  /** Texte avant le premier point (toute la question s'il n'y a pas de points). */
  readonly intro: string
  /** Vide si la question ne contient pas au moins deux points numérotés. */
  readonly points: readonly QuestionPoint[]
}

type Delimiter = '.' | ')'

interface Marker {
  readonly n: number
  readonly delimiter: Delimiter
  /** Début du numéro. */
  readonly start: number
  /** Début du texte du point (après le délimiteur et l'espace). */
  readonly textStart: number
}

const MAX_DIGITS = 2

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9'
}

function isSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === ' '
}

function isDelimiter(char: string | undefined): char is Delimiter {
  return char === '.' || char === ')'
}

/**
 * Marqueurs candidats : « 1. » ou « 1) » (un ou deux chiffres), en début de texte ou après un
 * espace, suivis d'un espace. « #23. », « v2.0 » ou « 500 caractères » n'en sont pas.
 */
function findMarkers(body: string): Marker[] {
  const markers: Marker[] = []
  let index = 0
  while (index < body.length) {
    const startsNumber = isDigit(body[index]) && (index === 0 || isSpace(body[index - 1]))
    if (!startsNumber) {
      index += 1
      continue
    }
    let end = index
    while (isDigit(body[end]) && end - index < MAX_DIGITS + 1) end += 1
    const delimiter = body[end]
    if (end - index <= MAX_DIGITS && isDelimiter(delimiter) && isSpace(body[end + 1])) {
      markers.push({
        n: Number(body.slice(index, end)),
        delimiter,
        start: index,
        textStart: end + 2,
      })
    }
    index = end
  }
  return markers
}

/** Écart maximal entre deux numéros d'une suite : « 1, 2, 4 » oui, « 2 … 10. » dans une phrase non. */
const MAX_GAP = 3
/** « 1 » candidats essayés au plus : le coût reste linéaire, même sur un corps hostile. */
const MAX_HEADS = 10

/** Suite qui part de `markers[first]` (un « 1 ») : même délimiteur, numéros croissants, écart borné. */
function sequenceFrom(markers: readonly Marker[], first: number): Marker[] {
  const head = markers[first]
  if (head === undefined) return []
  const sequence = [head]
  let last = head
  for (const marker of markers.slice(first + 1)) {
    if (marker.delimiter === head.delimiter && marker.n > last.n && marker.n <= last.n + MAX_GAP) {
      sequence.push(marker)
      last = marker
    }
  }
  return sequence
}

/**
 * Suite retenue : la plus longue de celles qui partent d'un « 1 » (la première à égalité). Elle
 * garde le délimiteur de son « 1 », des numéros strictement croissants, non consécutifs permis
 * (1, 2, 4) mais à écart borné. Un numéro isolé dans une phrase (« étape 1. du plan », « avec 10. »)
 * est ignoré.
 */
function pickSequence(markers: readonly Marker[]): Marker[] {
  let best: Marker[] = []
  let heads = 0
  for (let index = 0; index < markers.length && heads < MAX_HEADS; index += 1) {
    if (markers[index]?.n !== 1) continue
    heads += 1
    const candidate = sequenceFrom(markers, index)
    if (candidate.length > best.length) best = candidate
  }
  return best
}

/**
 * Découpe une question en points numérotés (`1)`, `1.`…), qu'ils soient sur une même ligne ou sur
 * plusieurs. Moins de deux points : la question entière est l'intro, sans points (un seul champ).
 */
export function splitQuestionPoints(body: string): QuestionPoints {
  const sequence = pickSequence(findMarkers(body))
  const head = sequence[0]
  if (head === undefined || sequence.length < 2) return { intro: body.trim(), points: [] }
  const points = sequence.map((marker, index) => ({
    n: marker.n,
    text: body.slice(marker.textStart, sequence[index + 1]?.start ?? body.length).trim(),
  }))
  return { intro: body.slice(0, head.start).trim(), points }
}

/**
 * Corps d'une réponse point par point : « 1. … » par point répondu, dans l'ordre de la question,
 * points sans réponse omis. Null si aucun point n'a de réponse (au moins un est requis).
 */
export function formatPointAnswers(
  points: readonly QuestionPoint[],
  answers: readonly string[],
): string | null {
  const lines = points.flatMap((point, index) => {
    const answer = answers[index]?.trim() ?? ''
    return answer === '' ? [] : [`${point.n}. ${answer}`]
  })
  return lines.length === 0 ? null : lines.join('\n')
}

/** Corps de la note « Marquer résolue sans répondre ». */
export const RESOLVED_WITHOUT_ANSWER = 'Question marquée résolue, sans réponse.'
