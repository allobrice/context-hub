/** Longueur maximale d'un chemin de retour après connexion. */
const MAX_LENGTH = 2000

/**
 * Chemin de retour après connexion : un chemin relatif à l'UI uniquement (`/…`), jamais une URL
 * absolue ni `//hôte` (open redirect) ; `/` sinon. Partagé par le serveur (retour de GitHub) et l'UI
 * (écran de connexion).
 */
export function safeReturnTo(raw: string | null | undefined): string {
  if (raw === undefined || raw === null || raw.length > MAX_LENGTH) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/'
  for (const char of raw) if (char.charCodeAt(0) < 0x20 || char === '\u007f') return '/'
  return raw
}
