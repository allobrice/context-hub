/** Base visée par les scripts `db:*` : `DATABASE_URL` (chargée depuis `.env` ou `.env.local`). */
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim()
  if (!url) {
    throw new Error(
      'DATABASE_URL manquante : la définir (voir .env.example), ex. postgres://context_hub:…@127.0.0.1:5432/context_hub',
    )
  }
  return url
}

/** URL affichable : sans utilisateur ni mot de passe (jamais de secret dans la sortie). */
export function describeDatabase(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return 'DATABASE_URL (illisible)'
  }
}
