import { InMemoryMissionRepository } from '../../infrastructure/in-memory/InMemoryMissionRepository.ts'
import { createTestServices } from '../renderApp.tsx'
import { describeServicesContract } from './servicesContract.ts'

describeServicesContract('in-memory', () => {
  const services = createTestServices()
  const { missions } = services
  if (!(missions instanceof InMemoryMissionRepository)) {
    throw new Error('Services de test : un InMemoryMissionRepository est attendu')
  }
  return Promise.resolve({
    services,
    sessions: {
      take: (slug) => missions.takeAsSession(slug, 'contrat-1'),
      complete: (slug, token) => missions.completeAsSession(slug, token, 'Fait par le contrat'),
    },
    dispose: () => Promise.resolve(),
  })
})
