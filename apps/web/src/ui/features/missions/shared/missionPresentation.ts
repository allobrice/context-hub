/**
 * Libellés et tons des écrans Missions (SPEC §8.4, maquettes 31–39) : fonctions pures, horloge
 * injectée. Partagés par la file et le détail.
 */
import type { Scope } from '@mnemo/domain/context/types.ts'
import type { BatchValidationResult } from '../../../../application/missions/validateMissions.ts'
import type {
  Mission,
  MissionEvent,
  MissionEventActor,
  MissionQueueFilter,
  MissionStatus,
  MissionStatusCounts,
  MissionSummary,
  MissionView,
  Priority,
} from '@mnemo/domain/missions/types.ts'
import {
  livePrerequisites,
  pendingPrerequisites,
  type MissionPrerequisite,
} from '@mnemo/domain/missions/dependencies.ts'
import { isLeaseExpired } from '@mnemo/domain/sessions/lease.ts'

import type { BadgeTone } from '../../../components/Badge/Badge.tsx'
import { formatRelativeDate, plural } from '../../../lib/format.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const dayMonth = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' })

export const MISSION_STATUS_LABELS: Readonly<Record<MissionStatus, string>> = {
  draft: 'À valider',
  ready: 'Prête',
  in_progress: 'En cours',
  done: 'Terminée',
  dropped: 'Abandonnée',
  expired: 'Expirée',
}

/** Tons des badges (maquettes : b-draft, b-arch, b-acc, b-pub). */
export const MISSION_STATUS_TONES: Readonly<Record<MissionStatus, BadgeTone>> = {
  draft: 'warn',
  ready: 'neutral',
  in_progress: 'accent',
  done: 'ok',
  dropped: 'neutral',
  expired: 'neutral',
}

/**
 * Statut affiché : le statut, ou « En attente » pour une mission prête dont un prérequis n'est pas
 * terminé. L'attente est dérivée (`waiting`), jamais stockée : la mission reste `ready` en base.
 */
export type MissionDisplayStatus = MissionStatus | 'waiting'

export function displayStatus(
  mission: Pick<MissionView, 'status' | 'waiting'>,
): MissionDisplayStatus {
  return mission.status === 'ready' && mission.waiting ? 'waiting' : mission.status
}

/**
 * Version d'une ligne de la file pour `useRecentlyChanged` : `updatedAt` ne bouge pas quand une
 * dépendante est débloquée (l'attente est dérivée des prérequis), l'état d'attente est donc inclus.
 */
export function missionRowVersion(mission: Pick<MissionView, 'updatedAt' | 'waiting'>): string {
  return `${mission.updatedAt}|${mission.waiting ? 'waiting' : 'ready'}`
}

export const DISPLAY_STATUS_LABELS: Readonly<Record<MissionDisplayStatus, string>> = {
  ...MISSION_STATUS_LABELS,
  waiting: 'En attente',
}

export const DISPLAY_STATUS_TONES: Readonly<Record<MissionDisplayStatus, BadgeTone>> = {
  ...MISSION_STATUS_TONES,
  waiting: 'neutral',
}

/**
 * Prérequis non terminés qui ne le seront pas d'eux-mêmes : expirés (définitivement, aucune commande
 * ne rouvre une mission expirée) ou abandonnés (tant qu'un humain ne les rouvre pas). La mission qui
 * en dépend reste en attente sans qu'aucune session puisse la débloquer.
 */
export function closedPrerequisites(
  prereqs: readonly MissionPrerequisite[],
): MissionPrerequisite[] {
  const live = new Set(livePrerequisites(prereqs).map((prereq) => prereq.slug))
  return pendingPrerequisites(prereqs).filter((prereq) => !live.has(prereq.slug))
}

function prerequisiteLabel(prereq: MissionPrerequisite): string {
  return `${prereq.slug} (${MISSION_STATUS_LABELS[prereq.status].toLowerCase()})`
}

/**
 * « attend : auth-endpoint-session (en cours) » : les prérequis non terminés, dans l'ordre. Un
 * prérequis expiré ou abandonné l'emporte : « bloquée : auth-contrat-session (expirée) ».
 */
export function waitingSubline(mission: Pick<MissionView, 'dependsOn'>): string {
  const closed = closedPrerequisites(mission.dependsOn)
  if (closed.length > 0) return `bloquée : ${closed.map(prerequisiteLabel).join(', ')}`
  return `attend : ${pendingPrerequisites(mission.dependsOn).map(prerequisiteLabel).join(', ')}`
}

export const MISSION_FILTER_LABELS: Readonly<Record<MissionQueueFilter, string>> = {
  todo: 'Actives',
  to_validate: 'À valider',
  ready: 'Prêtes',
  in_progress: 'En cours',
  archived: 'Archivées',
  all: 'Toutes',
}

export function scopeLabel(scope: Scope): string {
  switch (scope.kind) {
    case 'personal':
      return 'Portée personnelle'
    case 'project':
      return 'Portée projet'
    case 'team':
      return 'Portée équipe'
  }
}

/** P1 en danger (maquette 31), les autres neutres. */
export function priorityTone(priority: Priority): 'danger' | 'neutral' {
  return priority === 'P1' ? 'danger' : 'neutral'
}

/** Durée écoulée compacte : « 18 min », « 3 h », « 2 j ». */
export function elapsedLabel(iso: string, now: Date): string {
  const elapsed = Math.max(0, now.getTime() - Date.parse(iso))
  if (elapsed < HOUR) return `${String(Math.max(1, Math.floor(elapsed / MINUTE)))} min`
  if (elapsed < DAY) return `${String(Math.floor(elapsed / HOUR))} h`
  return `${String(Math.floor(elapsed / DAY))} j`
}

/**
 * Fichiers cités par la mission et modifiés au dernier contrôle connu. Seule source du compte, pour
 * la file comme pour le détail : un chemin hors mission (rapporté avant le filtrage du serveur)
 * n'est ni compté ni affiché.
 */
export function changedCodeFiles(mission: Pick<Mission, 'codeRef' | 'freshness'>): string[] {
  const changed = new Set(mission.freshness?.changedFiles ?? [])
  return mission.codeRef.files.filter((path) => changed.has(path))
}

const FULL_SHA = /^[0-9a-f]{8,64}$/i
const SHORT_SHA_LENGTH = 7

/** SHA abrégé comme le fait git (7 caractères) ; une autre référence est laissée telle quelle. */
export function shortCommit(commit: string): string {
  return FULL_SHA.test(commit) ? commit.slice(0, SHORT_SHA_LENGTH) : commit
}

/**
 * Code d'origine : à jour, ou N fichiers modifiés depuis la création (dernier contrôle connu). Le
 * libellé porte le SHA abrégé ; `title` garde le commit complet (infobulle).
 */
export function codeRefState(mission: Pick<Mission, 'codeRef' | 'freshness'>): {
  readonly tone: 'ok' | 'warn'
  readonly label: string
  readonly title: string
} {
  const changed = changedCodeFiles(mission).length
  const title = `Commit ${mission.codeRef.commit}`
  return changed === 0
    ? { tone: 'ok', label: `À jour (${shortCommit(mission.codeRef.commit)})`, title }
    : { tone: 'warn', label: plural(changed, 'fichier modifié', 'fichiers modifiés'), title }
}

/**
 * Sous-ligne du statut dans la file : qui, depuis quand, ou ce qui est attendu (SPEC §8.4).
 * `MissionSummary` est discriminée par statut : une mission en cours a toujours son claim.
 */
export function statusSubline(mission: MissionSummary, now: Date): string {
  const closed = (verb: string) =>
    mission.closedAt === null ? verb : `${verb} ${formatRelativeDate(mission.closedAt, now)}`
  switch (mission.status) {
    case 'draft':
      return mission.scope.kind === 'personal'
        ? 'validation requise'
        : `${scopeLabel(mission.scope).toLowerCase()} : validation requise`
    case 'ready':
      if (mission.waiting) return waitingSubline(mission)
      return changedCodeFiles(mission).length > 0
        ? 'à revérifier avant de prendre'
        : 'en attente d’une session'
    case 'in_progress':
      // Échue mais pas encore balayée : la session ne travaille plus, la mission sera libérée.
      return isLeaseExpired(mission.claim, now)
        ? `${mission.claim.session.sessionLabel} · réservation échue`
        : `${mission.claim.session.sessionLabel} · réservée ${elapsedLabel(mission.claim.acquiredAt, now)}`
    case 'done':
      return closed('terminée')
    case 'dropped':
      return closed('abandonnée')
    case 'expired':
      return closed('expirée')
  }
}

/**
 * Échéance : « expire dans 13 j » tant qu'elle est ouverte, « archivée le 26 nov. » ensuite. Une
 * mission prête qui attend un prérequis vivant n'expire pas (le domaine refuse `expire`, puis rend
 * un délai complet au déblocage) : « échéance suspendue ». Un prérequis expiré ou abandonné ne la
 * retient plus : le décompte reprend.
 */
export function deadlineLabel(
  mission: Pick<MissionSummary, 'status' | 'closedAt' | 'expiresAt' | 'dependsOn'>,
  now: Date,
): string {
  if (mission.closedAt !== null) return `archivée le ${dayMonth.format(new Date(mission.closedAt))}`
  if (mission.status === 'ready' && livePrerequisites(mission.dependsOn).length > 0) {
    return 'échéance suspendue'
  }
  const left = Date.parse(mission.expiresAt) - now.getTime()
  if (left <= 0) return 'échéance dépassée'
  if (left < DAY) return `expire dans ${String(Math.max(1, Math.ceil(left / HOUR)))} h`
  return `expire dans ${String(Math.floor(left / DAY))} j`
}

export type LifecycleStepState = 'done' | 'current' | 'upcoming'

export interface LifecycleStep {
  readonly label: string
  readonly detail: string
  readonly state: LifecycleStepState
}

/** Dernier événement d'un type, ou undefined. */
function lastEvent(events: readonly MissionEvent[], type: MissionEvent['type']) {
  return events.filter((event) => event.type === type).at(-1)
}

/**
 * Frise du cycle de vie en 4 étapes (À valider → Prête → En cours → Terminée) : étapes passées
 * cochées, étape courante en accent (SPEC §8.4, maquettes 34–38). `nameOf` : nom affiché d'un
 * acteur, le même que dans l'historique (`actorName` du détail, noms renvoyés avec le détail).
 */
export function lifecycleSteps(
  mission: Mission,
  events: readonly MissionEvent[],
  now: Date,
  nameOf: (actor: MissionEventActor) => string,
): readonly LifecycleStep[] {
  const index = { draft: 0, ready: 1, in_progress: 2, done: 3, dropped: 3, expired: 3 }[
    mission.status
  ]
  const state = (step: number): LifecycleStepState =>
    step < index ? 'done' : step === index ? 'current' : 'upcoming'
  const author = mission.origin.session?.sessionLabel ?? mission.origin.createdBy
  const taken = lastEvent(events, 'taken')
  // Mission terminée : durée de traitement (prise → fin), indépendante de l'horloge (maquette 38).
  const finishedAt = lastEvent(events, 'completed')?.at ?? mission.closedAt
  const takenDetail =
    mission.status === 'in_progress'
      ? `${mission.claim.session.sessionLabel} · ${elapsedLabel(mission.claim.acquiredAt, now)}`
      : taken === undefined
        ? 'prise par 1 session'
        : `${nameOf(taken.actor)} · ${elapsedLabel(
            taken.at,
            finishedAt === null ? now : new Date(finishedAt),
          )}`
  return [
    { label: 'À valider', detail: `écrite par ${author}`, state: state(0) },
    {
      label: 'Prête',
      detail:
        mission.validation === null
          ? mission.status === 'draft'
            ? 'après validation'
            : 'sans validation requise'
          : `validée par ${nameOf({ userId: mission.validation.by })}`,
      state: state(1),
    },
    {
      label: 'En cours',
      detail:
        mission.status === 'done' || mission.status === 'in_progress'
          ? takenDetail
          : 'prise par 1 session',
      state: mission.status === 'dropped' || mission.status === 'expired' ? 'upcoming' : state(2),
    },
    {
      label: 'Terminée',
      detail: mission.status === 'done' ? 'résultat enregistré' : 'puis archivée',
      state: mission.status === 'done' ? 'current' : 'upcoming',
    },
  ]
}

export interface BatchSegment {
  readonly status: MissionDisplayStatus
  readonly count: number
  readonly label: string
}

/**
 * Barre d'avancement du bloc « Origine » : terminées, en cours, prêtes, en attente, à valider,
 * abandonnées. Les missions en attente sont comptées à part des prêtes (`waiting` ≤ prêtes).
 */
const BATCH_ORDER = [
  'done',
  'in_progress',
  'ready',
  'waiting',
  'draft',
  'dropped',
  'expired',
] as const satisfies readonly MissionDisplayStatus[]

const BATCH_LABELS: Readonly<Record<MissionDisplayStatus, readonly [string, string]>> = {
  done: ['terminée', 'terminées'],
  in_progress: ['en cours', 'en cours'],
  ready: ['prête', 'prêtes'],
  waiting: ['en attente', 'en attente'],
  draft: ['à valider', 'à valider'],
  dropped: ['abandonnée', 'abandonnées'],
  expired: ['expirée', 'expirées'],
}

export function batchSegments(counts: MissionStatusCounts, waiting = 0): readonly BatchSegment[] {
  const waitingCount = Math.min(Math.max(0, waiting), counts.ready)
  const display: Readonly<Record<MissionDisplayStatus, number>> = {
    ...counts,
    ready: counts.ready - waitingCount,
    waiting: waitingCount,
  }
  return BATCH_ORDER.filter((status) => display[status] > 0).map((status) => {
    const [one, many] = BATCH_LABELS[status]
    return { status, count: display[status], label: plural(display[status], one, many) }
  })
}

/** Compte rendu d'une validation en lot (`validateMissions`), commun à la file et à l'accueil. */
export interface BatchValidationReport {
  /** « 3 validées, 1 a changé depuis : à revoir » ; les autres refus à part (« 1 refusée »). */
  readonly text: string
  readonly tone: 'ok' | 'warn'
  /** Missions à revoir (conflits d'abord, puis refus) : elles restent cochées. */
  readonly toReview: readonly string[]
}

/** Compte rendu d'une validation en lot (SPEC-UX §2), d'après le résultat de `validateMissions`. */
export function batchValidationReport({
  validated,
  conflicts,
  failed,
}: Pick<
  BatchValidationResult<unknown>,
  'validated' | 'conflicts' | 'failed'
>): BatchValidationReport {
  const parts = [plural(validated.length, 'validée', 'validées')]
  if (conflicts.length > 0) {
    parts.push(
      `${String(conflicts.length)} ${conflicts.length > 1 ? 'ont changé' : 'a changé'} depuis : à revoir`,
    )
  }
  if (failed.length > 0) parts.push(plural(failed.length, 'refusée', 'refusées'))
  const toReview = [...conflicts, ...failed.map(({ slug }) => slug)]
  return { text: parts.join(', '), tone: toReview.length > 0 ? 'warn' : 'ok', toReview }
}

/** Seules les missions à valider se cochent dans la file : la sélection sert à « Valider la sélection ». */
export function isCheckable(mission: Pick<MissionSummary, 'status'>): boolean {
  return mission.status === 'draft'
}
