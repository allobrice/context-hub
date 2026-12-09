/** Utilisateur connecté et canal d'authentification (`ui` : session cookie ; `agent` : jeton). */
export interface CurrentSession {
  readonly user: { readonly id: string; readonly name: string }
  readonly channel: 'ui' | 'agent'
}

/** Moyens de connexion offerts par le serveur. */
export interface LoginProviders {
  readonly github: boolean
  readonly devLogin: boolean
}

/** Connexion de l'UI : session courante, écran de connexion, déconnexion. */
export interface SessionRepository {
  /** @throws UnauthorizedError si aucune session n'est ouverte */
  current(): Promise<CurrentSession>
  providers(): Promise<LoginProviders>
  /** URL de connexion GitHub (navigation du navigateur), avec la page où revenir. */
  loginUrl(returnTo: string): string
  /** Connexion de dev sans GitHub. @throws UnauthorizedError si le compte est inconnu */
  devLogin(userId: string): Promise<void>
  logout(): Promise<void>
}
