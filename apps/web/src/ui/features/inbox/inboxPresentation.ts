/** Accueil « À traiter » (SPEC-UX §1, maquette 01) : fonctions pures, sans React. */
import type { LocalDraft } from '../../../application/ports/DraftStorage.ts'
import type { AgentToken } from '../../../application/ports/TokenRepository.ts'
import type { MyDraft } from '@mnemo/domain/context/drafts.ts'
import { remainingFindings } from '@mnemo/domain/context/editing.ts'
import { publishBlockers, type PublishBlocker } from '@mnemo/domain/context/publish.ts'
import { scanContent } from '@mnemo/domain/context/scan.ts'
import type { MissionSummary } from '@mnemo/domain/missions/types.ts'

/** Missions à valider montrées sur l'accueil ; les autres sont dans l'écran Missions. */
export const INBOX_MISSION_COUNT = 4

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** Pastille d'urgence : une mission à valider expire sous 72 h. */
const URGENT_MS = 72 * HOUR

type Sortable = Pick<MissionSummary, 'priority' | 'expiresAt' | 'slug'>

/** Priorité (P1 d'abord), puis expiration la plus proche (SPEC-UX §1). */
export function compareToValidate(a: Sortable, b: Sortable): number {
  if (a.priority !== b.priority) return a.priority < b.priority ? -1 : 1
  if (a.expiresAt !== b.expiresAt) return a.expiresAt < b.expiresAt ? -1 : 1
  return a.slug.localeCompare(b.slug)
}

/** « expirent dans 3 j » (la plus proche, sous 72 h), ou null : pas de pastille. */
export function urgencyLabel(
  missions: readonly Pick<MissionSummary, 'expiresAt'>[],
  now: Date,
): string | null {
  const soonest = Math.min(...missions.map((mission) => Date.parse(mission.expiresAt)))
  const left = soonest - now.getTime()
  if (!Number.isFinite(left) || left > URGENT_MS) return null
  const verb = missions.length > 1 ? 'expirent' : 'expire'
  if (left <= 0) return `${verb} aujourd’hui`
  if (left < DAY) return `${verb} dans ${String(Math.max(1, Math.ceil(left / HOUR)))} h`
  return `${verb} dans ${String(Math.floor(left / DAY))} j`
}

/** « 4 missions P1 sur 10 » (même priorité), sinon « Les 4 plus prioritaires sur 10 ». */
export function shownLabel(
  shown: readonly Pick<MissionSummary, 'priority'>[],
  total: number,
): string {
  const priority = shown[0]?.priority
  if (priority !== undefined && shown.every((mission) => mission.priority === priority)) {
    return `${String(shown.length)} ${shown.length > 1 ? 'missions' : 'mission'} ${priority} sur ${String(total)}`
  }
  return `Les ${String(shown.length)} plus prioritaires sur ${String(total)}`
}

/** Lot commun à toutes les missions données (« Valider le lot (N)… »), ou null. */
export function commonBatch(
  missions: readonly Pick<MissionSummary, 'origin'>[],
): { readonly batchId: string; readonly label: string } | null {
  const first = missions[0]
  const batchId = first?.origin.batchId ?? null
  if (first === undefined || batchId === null) return null
  return missions.every((mission) => mission.origin.batchId === batchId)
    ? { batchId, label: first.origin.label }
    : null
}

export const BLOCKER_LABELS: Readonly<Record<PublishBlocker, string>> = {
  'secret-detected': 'Secret détecté',
  'title-empty': 'Titre manquant',
  'version-note-empty': 'Note de version manquante',
  'description-too-long': 'Description trop longue',
  'suspicious-prompt': 'Instruction suspecte dans un prompt MCP',
}

/**
 * Ce qui bloque la publication. Une copie locale de l'éditeur (autosave, faux positifs justifiés)
 * est ce que « Reprendre » rouvrira : ses blocages priment sur ceux du serveur, qui ignore les faux
 * positifs marqués dans le navigateur.
 */
export function draftBlockers(draft: MyDraft, local: LocalDraft | null): readonly PublishBlocker[] {
  if (local === null) return draft.blockers
  const { title, description, versionNote, exposeAsPrompt, content } = local.draft
  return publishBlockers(
    { title, description, versionNote, exposeAsPrompt },
    remainingFindings(scanContent(content), local.falsePositives),
  )
}

/** Jeton actif qui expire le premier (encart « Connexion »), ou null. */
export function nextExpiringToken(tokens: readonly AgentToken[]): AgentToken | null {
  return tokens
    .filter((token) => token.status === 'active' && token.expiresAt !== null)
    .reduce<AgentToken | null>(
      (soonest, token) =>
        soonest === null || (token.expiresAt ?? '') < (soonest.expiresAt ?? '') ? token : soonest,
      null,
    )
}
