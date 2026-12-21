/** Libellés et tons des écrans Workspaces (SPEC §7.3–7.4, maquettes 23–30) : fonctions pures. */
import {
  ENTRY_KINDS,
  isSystemAuthor,
  type Claim,
  type EntryAuthor,
  type EntryKind,
  type SystemSource,
  type WorkspaceDisplayStatus,
  type WorkspaceEntry,
} from '@mnemo/domain/workspaces/types.ts'

import type { BadgeTone } from '../../components/Badge/Badge.tsx'
import { formatRelativeDate, plural } from '../../lib/format.ts'

export const DISPLAY_STATUS_LABELS: Readonly<Record<WorkspaceDisplayStatus, string>> = {
  open: 'Ouvert',
  inactive: 'Inactif',
  closed: 'Fermé',
}

export const DISPLAY_STATUS_TONES: Readonly<Record<WorkspaceDisplayStatus, BadgeTone>> = {
  open: 'ok',
  inactive: 'warn',
  closed: 'neutral',
}

export const ENTRY_KIND_LABELS: Readonly<Record<EntryKind, string>> = {
  note: 'Note',
  decision: 'Décision',
  question: 'Question',
  handoff: 'Passation',
  status: 'Statut',
  system: 'Système',
}

const ENTRY_KIND_TONES: Readonly<Record<EntryKind, BadgeTone>> = {
  note: 'neutral',
  decision: 'accent',
  question: 'warn',
  handoff: 'ok',
  status: 'neutral',
  system: 'neutral',
}

/**
 * Vues du journal (SPEC-UX §3, maquette 04) : « Échanges » (tout sauf le système, par défaut),
 * Décisions, Questions. Le système s'ajoute à part (case « Afficher le système »).
 */
export type JournalChip = 'exchanges' | 'decision' | 'question'
/** `resolved` : questions résolues seulement (lien « N questions résolues »), sous la puce Questions. */
export type JournalView = JournalChip | 'resolved'

export const JOURNAL_VIEWS: readonly { readonly value: JournalChip; readonly label: string }[] = [
  { value: 'exchanges', label: 'Échanges' },
  { value: 'decision', label: 'Décisions' },
  { value: 'question', label: 'Questions' },
]

/** Nombre d'entrées d'une vue (compteur de sa puce), d'après les compteurs du détail. */
export function journalViewCount(view: JournalChip, counts: Readonly<Record<EntryKind, number>>) {
  if (view !== 'exchanges') return counts[view]
  return ENTRY_KINDS.reduce((total, kind) => (kind === 'system' ? total : total + counts[kind]), 0)
}

/**
 * Entrée visible dans une vue. Le système n'apparaît que sous « Échanges » et sur demande ; une
 * écriture bloquée par le hook reste toujours visible sous « Échanges » (alerte critique).
 * « Résolues » : questions que le détail connaît (`seq` ≤ `knownSeq`, son nombre d'entrées : les
 * `seq` n'ont pas de trou) et ne compte pas parmi les ouvertes. Une question reçue en direct, plus
 * récente que le détail, n'y apparaît pas avant la relecture de celui-ci.
 */
export function isInJournalView(
  entry: WorkspaceEntry,
  view: JournalView,
  showSystem: boolean,
  questions: { readonly open: ReadonlySet<number>; readonly knownSeq: number } = {
    open: new Set(),
    knownSeq: Number.POSITIVE_INFINITY,
  },
): boolean {
  if (view === 'resolved') {
    return (
      entry.kind === 'question' && entry.seq <= questions.knownSeq && !questions.open.has(entry.seq)
    )
  }
  if (view !== 'exchanges') return entry.kind === view
  if (entry.kind !== 'system') return true
  return showSystem || isBlockedWrite(entry)
}

/** Types que l'humain publie depuis le composeur (SPEC-UX §3 : Note / Décision / Question). */
export const COMPOSER_KINDS = [
  { value: 'note', label: 'Note' },
  { value: 'decision', label: 'Décision' },
  { value: 'question', label: 'Question' },
] as const

export type ComposerKind = (typeof COMPOSER_KINDS)[number]['value']

const SYSTEM_SOURCE_LABELS: Readonly<Record<SystemSource, string>> = {
  claim: 'claim',
  hook: 'hook PreToolUse',
  lifecycle: 'cycle de vie',
  mission: 'mission',
  notification: 'notification Teams',
}

/** Un blocage d'écriture par le hook : fond danger (maquette 26, #48). */
export function isBlockedWrite(entry: WorkspaceEntry): boolean {
  return isSystemAuthor(entry.author) && entry.author.system === 'hook'
}

export function entryTone(entry: WorkspaceEntry): BadgeTone {
  return isBlockedWrite(entry) ? 'danger' : ENTRY_KIND_TONES[entry.kind]
}

/** Auteur affiché : session (mono) et « utilisateur · repo », ou « mnemo » et la source. */
export function authorLines(author: EntryAuthor): { session: string; detail: string } {
  if (isSystemAuthor(author)) {
    return { session: 'mnemo', detail: SYSTEM_SOURCE_LABELS[author.system] }
  }
  return {
    session: author.sessionLabel,
    detail: author.repo === null ? author.userName : `${author.userName} · ${author.repo}`,
  }
}

const SECOND = 1000
const MINUTE = 60 * SECOND

const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Activité récente (maquettes 23 et 26) : « il y a 40 s », « il y a 2 min », « il y a 1 h »,
 * « il y a 8 j », puis la date (format relatif de l'application) au-delà de 30 jours.
 */
export function formatElapsed(iso: string, now: Date): string {
  const elapsed = now.getTime() - Date.parse(iso)
  if (elapsed < 5 * SECOND) return 'à l’instant'
  if (elapsed < MINUTE) return `il y a ${Math.floor(elapsed / SECOND)} s`
  if (elapsed < HOUR) return `il y a ${Math.floor(elapsed / MINUTE)} min`
  if (elapsed < DAY) return `il y a ${Math.floor(elapsed / HOUR)} h`
  if (elapsed < 30 * DAY) return `il y a ${Math.floor(elapsed / DAY)} j`
  return formatRelativeDate(iso, now)
}

/** Dernière activité d'un participant : « à l'instant », « il y a 40 s », « inactif · 25 min ». */
export function participantActivity(lastSeenAt: string, active: boolean, now: Date): string {
  if (active) return formatElapsed(lastSeenAt, now)
  const minutes = Math.floor((now.getTime() - Date.parse(lastSeenAt)) / MINUTE)
  return minutes < 60
    ? `inactif · ${minutes} min`
    : `inactif · ${formatRelativeDate(lastSeenAt, now)}`
}

/** Minutes restantes avant l'expiration d'un claim (0 si déjà expiré). */
export function minutesLeft(claim: Pick<Claim, 'expiresAt'>, now: Date): number {
  return Math.max(0, Math.ceil((Date.parse(claim.expiresAt) - now.getTime()) / MINUTE))
}

/** Sous 5 minutes, le TTL restant est signalé (warn, SPEC §7.4). */
export const CLAIM_WARNING_MINUTES = 5

/** « 3 actives / 4 » (maquettes 23 et 26). */
export function sessionsLabel(active: number, total: number): string {
  return `${plural(active, 'active', 'actives')} / ${total}`
}

/** Ancre d'une question ouverte (lien depuis l'accueil, « Voir en haut » du journal). */
export function questionAnchor(seq: number): string {
  return `question-${seq}`
}

/** « 0 active sur 5 », « 3 actives sur 4 » (colonne Sessions, maquette 04). */
export function activeSessionsLabel(active: number, total: number): string {
  return `${plural(active, 'active', 'actives')} sur ${total}`
}

/** Jours entiers écoulés (bandeau d'inactivité, pastille des questions). */
export function elapsedDays(iso: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY))
}

/** Pastille des questions ouvertes : « 1 sans réponse depuis 6 j », « 2 sans réponse depuis 3 h ». */
export function unansweredLabel(count: number, oldestIso: string, now: Date): string {
  return `${count} ${unansweredSince(oldestIso, now)}`
}

/** « sans réponse depuis 6 j » (une question de l'accueil, la plus ancienne d'une pastille). */
export function unansweredSince(iso: string, now: Date): string {
  const elapsed = now.getTime() - Date.parse(iso)
  const since =
    elapsed >= DAY
      ? `${Math.floor(elapsed / DAY)} j`
      : elapsed >= HOUR
        ? `${Math.floor(elapsed / HOUR)} h`
        : `${Math.max(1, Math.floor(elapsed / MINUTE))} min`
  return `sans réponse depuis ${since}`
}

/** Durée d'ouverture d'un workspace fermé : « 2 h 20 », « 3 j ». */
export function formatDuration(fromIso: string, toIso: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / MINUTE))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60}`
  return `${Math.floor(hours / 24)} j`
}

/** Contenu prérempli de l'éditeur pour « Proposer comme contexte » (brouillon, publié par un humain). */
export function proposalFromEntry(
  workspace: { readonly slug: string; readonly title: string },
  entry: WorkspaceEntry,
): { title: string; description: string; content: string } {
  const firstSentence = entry.body.split(/(?<=[.!?])\s/)[0] ?? entry.body
  const title = firstSentence.length > 80 ? `${firstSentence.slice(0, 79)}…` : firstSentence
  const { session } = authorLines(entry.author)
  return {
    title,
    description: `Décision #${entry.seq} du workspace ${workspace.slug}`,
    content: [
      `# ${title}`,
      '',
      entry.body,
      '',
      `> Proposé depuis la décision #${entry.seq} (${session}) du workspace « ${workspace.title} ». À relire avant publication.`,
      ...(entry.files.length > 0
        ? ['', '## Fichiers', '', ...entry.files.map((file) => `- \`${file}\``)]
        : []),
    ].join('\n'),
  }
}

/** Aide du champ webhook Teams (création et réglages du workspace). */
export const TEAMS_WEBHOOK_HINT =
  'URL d’un webhook Workflows Teams : dans le canal, « … » → Workflows → « Publier dans un canal lorsqu’une requête webhook est reçue ». Elle est traitée comme un secret.'
