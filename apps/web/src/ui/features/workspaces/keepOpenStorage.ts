/**
 * « Garder ouvert » (bandeau d'inactivité, SPEC-UX §3) : le bandeau est masqué 7 jours pour ce
 * workspace, dans ce navigateur. localStorage peut être indisponible : jamais d'exception.
 */
const KEY_PREFIX = 'mnemo:workspace-kept-open:'
export const KEEP_OPEN_MS = 7 * 24 * 60 * 60 * 1000

/** Vrai si « Garder ouvert » a été choisi il y a moins de 7 jours. */
export function isKeptOpen(slug: string, now: Date): boolean {
  try {
    const until = Date.parse(localStorage.getItem(KEY_PREFIX + slug) ?? '')
    return Number.isFinite(until) && until > now.getTime()
  } catch {
    return false
  }
}

export function keepOpen(slug: string, now: Date): void {
  try {
    localStorage.setItem(KEY_PREFIX + slug, new Date(now.getTime() + KEEP_OPEN_MS).toISOString())
  } catch {
    // Stockage indisponible : le bandeau reste masqué pour cette visite seulement.
  }
}
