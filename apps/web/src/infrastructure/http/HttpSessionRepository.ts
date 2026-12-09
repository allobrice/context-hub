import type {
  CurrentSession,
  LoginProviders,
  SessionRepository,
} from '../../application/ports/SessionRepository.ts'
import { unwrap, unwrapEmpty, type ApiClient } from './apiClient.ts'
import type { CsrfToken } from './csrf.ts'

/** Session cookie de l'UI : le navigateur porte le cookie (HttpOnly), le front le jeton CSRF. */
export class HttpSessionRepository implements SessionRepository {
  constructor(
    private readonly api: ApiClient,
    private readonly baseUrl: string,
    private readonly csrf: CsrfToken,
  ) {}

  async current(): Promise<CurrentSession> {
    const me = await unwrap(this.api.GET('/api/auth/me'))
    this.csrf.set(me.csrfToken)
    return { user: me.user, channel: me.channel }
  }

  providers(): Promise<LoginProviders> {
    return unwrap(this.api.GET('/api/auth/providers'))
  }

  loginUrl(returnTo: string): string {
    return `${this.baseUrl}/api/auth/login?${new URLSearchParams({ returnTo }).toString()}`
  }

  async devLogin(userId: string): Promise<void> {
    await unwrapEmpty(this.api.POST('/api/auth/dev-login', { body: { userId } }))
  }

  async logout(): Promise<void> {
    await unwrapEmpty(this.api.POST('/api/auth/logout'))
    this.csrf.set(null)
  }
}
