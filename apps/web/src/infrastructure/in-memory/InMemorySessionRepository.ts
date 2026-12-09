import { UnauthorizedError } from '../../application/errors.ts'
import type {
  CurrentSession,
  LoginProviders,
  SessionRepository,
} from '../../application/ports/SessionRepository.ts'
import type { SimulationOptions } from './simulation.ts'

const DEMO_USER = { id: 'brice', name: 'Brice' }

/**
 * Session de démo : Brice est connecté, sauf en `?mock=signed-out` ou après une déconnexion. La
 * connexion de dev (seul moyen offert sans serveur) rouvre la session.
 */
export class InMemorySessionRepository implements SessionRepository {
  private signedIn: boolean | null = null
  private user = DEMO_USER

  constructor(private readonly simulation: SimulationOptions) {}

  current(): Promise<CurrentSession> {
    const signedIn = this.signedIn ?? this.simulation.mode() !== 'signed-out'
    if (!signedIn) return Promise.reject(new UnauthorizedError())
    return Promise.resolve({ user: this.user, channel: 'ui' })
  }

  providers(): Promise<LoginProviders> {
    return Promise.resolve({ github: false, devLogin: true })
  }

  loginUrl(returnTo: string): string {
    return returnTo
  }

  devLogin(userId: string): Promise<void> {
    if (userId.trim() === '') return Promise.reject(new UnauthorizedError())
    this.user = userId === DEMO_USER.id ? DEMO_USER : { id: userId, name: userId }
    this.signedIn = true
    return Promise.resolve()
  }

  logout(): Promise<void> {
    this.signedIn = false
    return Promise.resolve()
  }
}
