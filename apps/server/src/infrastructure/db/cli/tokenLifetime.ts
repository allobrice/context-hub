const DAY_MS = 24 * 60 * 60 * 1000
const MAX_DAYS = 3650
const DAYS = /^(\d{1,4})d$/

/**
 * Lit la durée de vie d'un jeton (`--expires`) : `90d` (jours, de 1 à 3650) ou `never`. Renvoie la
 * date d'expiration, `null` pour un jeton sans expiration, ou `undefined` si la valeur est invalide.
 */
export function parseTokenExpiry(value: string, now: Date): Date | null | undefined {
  const raw = value.trim().toLowerCase()
  if (raw === 'never') return null
  const days = Number(DAYS.exec(raw)?.[1])
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return undefined
  return new Date(now.getTime() + days * DAY_MS)
}
