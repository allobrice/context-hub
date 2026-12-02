/**
 * Écriture au journal du workspace des transitions d'une mission rattachée, APRÈS la transaction de
 * la mission (pas de transaction distribuée : une ligne peut se perdre sur un arrêt brutal).
 *
 * Le journal est un suivi, jamais une condition : un workspace fermé ou une écriture en échec est
 * ignoré, avec un avertissement qui ne porte que des identifiants (ni titre, ni prompt).
 *
 * Un acteur (session ou humain) qui n'est pas membre du workspace n'y écrit que la ligne d'état :
 * son texte libre (raison, livrables) n'atteint pas un journal injecté dans le contexte des membres.
 */
import {
  missionJournalLine,
  type MissionJournalSubject,
} from '@context-hub/domain/missions/journal.ts'
import type { MissionEvent, MissionEventActor } from '@context-hub/domain/missions/types.ts'
import { WorkspaceClosedError } from '@context-hub/domain/shared/errors.ts'

import type { Logger } from '../ports/Logger.ts'
import type { MissionJournal } from '../ports/MissionJournal.ts'

/** Une transition à journaliser : l'événement et la mission telle qu'il l'a laissée. */
export interface JournalTransition {
  readonly workspaceId: string | null
  readonly event: MissionEvent
  readonly mission: MissionJournalSubject
}

export class MissionJournalWriter {
  constructor(
    private readonly journal: MissionJournal,
    private readonly logger: Logger,
  ) {}

  /** Dans l'ordre donné ; une écriture en échec n'empêche pas les suivantes. */
  async write(transitions: readonly JournalTransition[]): Promise<void> {
    for (const transition of transitions) await this.writeOne(transition)
  }

  private async writeOne({ workspaceId, event, mission }: JournalTransition): Promise<void> {
    // Événement hors journal (fraîcheur) : aucune lecture de l'appartenance.
    if (workspaceId === null || missionJournalLine(event, mission) === null) return
    try {
      const freeText = await this.allowsFreeText(workspaceId, event.actor)
      const line = missionJournalLine(event, mission, { freeText })
      if (line !== null) await this.journal.record(workspaceId, line)
    } catch (error) {
      // Workspace fermé : cas attendu (lecture seule), en info ; toute autre erreur, en erreur.
      const closed = error instanceof WorkspaceClosedError
      this.logger[closed ? 'info' : 'error']('missions.journal_skipped', {
        mission: event.missionId,
        slug: event.missionSlug,
        workspace: workspaceId,
        event: event.type,
        reason: error instanceof Error ? error.name : 'unknown',
      })
    }
  }

  /** Le job n'écrit que des détails produits par le serveur ; un utilisateur, s'il est membre. */
  private allowsFreeText(workspaceId: string, actor: MissionEventActor): Promise<boolean> {
    if (!('userId' in actor)) return Promise.resolve(true)
    return this.journal.isMember(workspaceId, actor.userId)
  }
}
