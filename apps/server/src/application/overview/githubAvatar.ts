/** Taille demandée à GitHub, en px : le double de l'avatar de la sidebar (26 px), pour les écrans denses. */
export const GITHUB_AVATAR_SIZE = 64

/**
 * Avatar GitHub d'un compte, par son identifiant numérique (stable, contrairement au login). Servi par
 * le CDN public de github.com : aucun appel d'API ni jeton côté serveur.
 */
export function githubAvatarUrl(githubId: number): string {
  return `https://avatars.githubusercontent.com/u/${String(githubId)}?s=${String(GITHUB_AVATAR_SIZE)}&v=4`
}
