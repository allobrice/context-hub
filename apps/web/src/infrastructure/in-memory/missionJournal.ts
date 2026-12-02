/**
 * Journal d'un workspace rattaché à une mission, comme le serveur (`MissionJournal`) : une entrée
 * `system/mission` par événement (`missionJournalLine` du domaine, jamais le prompt). Un workspace
 * fermé est ignoré ; un acteur non membre n'écrit que la ligne d'état, sans texte libre.
 */
import { missionJournalLine } from '@context-hub/domain/missions/journal.ts'
import type { Mission, MissionEvent } from '@context-hub/domain/missions/types.ts'

import { appendEntry, type InMemoryState } from './InMemoryStore.ts'

export function recordInJournal(
  state: InMemoryState,
  mission: Mission,
  event: MissionEvent,
  at: Date,
): void {
  if (mission.workspaceId === null) return
  const record = state.workspaces.find(({ workspace }) => workspace.id === mission.workspaceId)
  if (record === undefined || record.workspace.status === 'closed') return
  const { actor } = event
  const freeText =
    'system' in actor || record.members.some((member) => member.userId === actor.userId)
  const body = missionJournalLine(event, mission, { freeText })
  if (body === null) return
  appendEntry(
    record,
    {
      kind: 'system',
      body,
      files: [],
      author: { system: 'mission' },
      redactions: 0,
      suspicious: false,
    },
    at,
  )
}
