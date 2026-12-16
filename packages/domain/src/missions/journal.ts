/**
 * Ligne de journal d'un workspace (entrée système, source `mission`) pour un événement d'une mission
 * rattachée : la session mère suit l'avancement du lot sans ouvrir chaque mission.
 *
 * ⚠️ Le prompt n'y figure JAMAIS : c'est une instruction écrite par un tiers, et le journal est
 * injecté dans le contexte des autres sessions. Le titre et une raison (rejet, abandon) restent des
 * données libres : ramenées à une ligne, et bornées (raison, détail, livrables).
 */
import { isReopenAfterExpiry } from './eventDetails.ts'
import type { Deliverable, Mission, MissionEvent, MissionEventActor } from './types.ts'

/** Longueur maximale d'un texte libre recopié (raison, détail, référence de livrable). */
export const MISSION_JOURNAL_REASON_MAX_LENGTH = 200
/** Livrables cités au plus ; les suivants sont comptés (« +N »). */
export const MISSION_JOURNAL_MAX_DELIVERABLES = 3

/**
 * `freeText: false` : la ligne d'état seule, sans le texte libre choisi par l'acteur (raison de rejet
 * ou d'abandon, livrables d'une fin). Pour un acteur qui n'est pas membre du workspace : il ne doit
 * pas pouvoir écrire de texte dans un journal injecté dans le contexte des autres sessions. Les
 * détails produits par le serveur (libération, modification, déblocage) restent.
 */
export interface MissionJournalOptions {
  readonly freeText: boolean
}

/** Ce que la ligne lit de la mission APRÈS l'événement (jamais le prompt). */
export type MissionJournalSubject = Pick<Mission, 'status' | 'result'>

/**
 * Texte court de l'entrée système d'un événement de mission ; `null` pour un événement qui n'a pas sa
 * place dans le journal du workspace (`freshness` : contrôle interne à la mission, fréquent, sans
 * changement d'état visible pour les autres sessions).
 */
export function missionJournalLine(
  event: MissionEvent,
  mission: MissionJournalSubject,
  options: MissionJournalOptions = { freeText: true },
): string | null {
  const subject = `Mission « ${oneLine(event.missionTitle)} »`
  const by = sessionSuffix(event.actor)
  const detail = event.detail === null ? '' : ` : ${bounded(event.detail)}`
  // Raison saisie par l'acteur (rejet, abandon) : texte libre.
  const reason = options.freeText ? detail : ''
  switch (event.type) {
    case 'created':
      return `${subject} créée${by} (${mission.status === 'draft' ? 'à valider' : 'prête'})`
    case 'validated':
      return `${subject} validée`
    case 'rejected':
      return `${subject} rejetée${reason}`
    case 'taken':
      return `${subject} prise${by}`
    case 'released':
      return `${subject} libérée${releasedSuffix(event)}`
    case 'freshness':
      return null
    case 'completed':
      return `${subject} terminée${by}${options.freeText ? completedSuffix(mission) : ''}`
    case 'dropped':
      return `${subject} abandonnée${by}${reason}`
    case 'expired':
      return `${subject} expirée`
    case 'reopened':
      return isReopenAfterExpiry(event)
        ? `${subject} rouverte après expiration (${mission.status === 'draft' ? 'à valider' : 'prête'})`
        : `${subject} rouverte`
    case 'edited':
      return `${subject} modifiée${detail}`
    case 'unblocked':
      return `${subject} débloquée${detail}`
    case 'purged':
      return `${subject} supprimée avec son lot`
  }
}

/** « par ios-1 » pour une session ; rien pour un humain (identifiant illisible) ou le job. */
function sessionSuffix(actor: MissionEventActor): string {
  return 'sessionLabel' in actor ? ` par ${actor.sessionLabel}` : ''
}

function releasedSuffix(event: MissionEvent): string {
  if ('sessionLabel' in event.actor) return sessionSuffix(event.actor)
  if (event.detail === null) return ''
  return 'userId' in event.actor ? ` (${bounded(event.detail)})` : ` : ${bounded(event.detail)}`
}

function completedSuffix(mission: MissionJournalSubject): string {
  if (mission.result === null) return ''
  const all = mission.result.deliverables
  const shown = all.slice(0, MISSION_JOURNAL_MAX_DELIVERABLES).map(deliverableLabel).join(', ')
  const hidden = all.length - MISSION_JOURNAL_MAX_DELIVERABLES
  const deliverables = hidden > 0 ? `${shown} +${String(hidden)}` : shown
  const unmet = mission.result.acceptanceMet ? '' : ' (critères d’acceptation non remplis)'
  return `${deliverables === '' ? '' : ` : ${deliverables}`}${unmet}`
}

function deliverableLabel(deliverable: Deliverable): string {
  switch (deliverable.kind) {
    case 'pr':
      return `PR ${bounded(deliverable.ref)}`
    case 'commit':
      return `commit ${bounded(deliverable.ref)}`
    case 'url':
      return bounded(deliverable.ref)
  }
}

/**
 * Texte libre ramené à une ligne : espaces (retours à la ligne compris) réduits à un seul, puis
 * caractères de contrôle (`\p{Cc}` : ESC des séquences ANSI, NUL…) et de format (`\p{Cf}` : marques
 * bidirectionnelles comme U+202E, caractères invisibles) retirés.
 */
function oneLine(text: string): string {
  return text
    .replace(/\s+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/**
 * Texte libre ramené à une ligne et borné à `MISSION_JOURNAL_REASON_MAX_LENGTH` points de code
 * (jamais une paire de substitution UTF-16 coupée en deux).
 */
function bounded(text: string): string {
  const line = oneLine(text)
  const codePoints = Array.from(line)
  return codePoints.length > MISSION_JOURNAL_REASON_MAX_LENGTH
    ? `${codePoints.slice(0, MISSION_JOURNAL_REASON_MAX_LENGTH - 1).join('')}…`
    : line
}
