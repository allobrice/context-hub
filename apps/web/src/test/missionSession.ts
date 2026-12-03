import type { InMemoryAppServices } from '../infrastructure/createInMemoryServices.ts'
import { InMemoryMissionRepository } from '../infrastructure/in-memory/InMemoryMissionRepository.ts'

/**
 * Joue une session Claude Code qui prend (après libération d'une prise existante) puis termine la
 * mission, comme le plugin : débloque les dépendantes dans le dépôt in-memory, sans événement
 * temps réel (le test l'émet lui-même).
 */
export async function finishAsSession(services: InMemoryAppServices, slug: string): Promise<void> {
  const { missions } = services
  if (!(missions instanceof InMemoryMissionRepository)) {
    throw new Error('Services de test : un InMemoryMissionRepository est attendu')
  }
  const current = await missions.get(slug)
  if (current.mission.status === 'in_progress') await missions.release(slug)
  const token = await missions.takeAsSession(slug, 'test-live')
  await missions.completeAsSession(slug, token, 'Fait par la session de test')
}
