import {
  readSecretFile,
  withDatabasePassword,
  type ReadSecretFile,
} from '../../config/secretFiles.ts'

/**
 * Base visée par les scripts `db:*` : `DATABASE_URL` (chargée depuis `.env` ou `.env.local`),
 * complétée par `CONTEXT_HUB_DATABASE_PASSWORD_FILE` s'il est défini (conteneur de production).
 */
export function databaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  read: ReadSecretFile = readSecretFile,
): string {
  const url = env.DATABASE_URL?.trim()
  if (!url) {
    throw new Error(
      'DATABASE_URL manquante : la définir (voir .env.example), ex. postgres://context_hub:…@127.0.0.1:5432/context_hub',
    )
  }
  const issues: string[] = []
  const complete = withDatabasePassword(url, env, read, issues)
  if (issues.length > 0) throw new Error(issues.join('\n'))
  return complete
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
