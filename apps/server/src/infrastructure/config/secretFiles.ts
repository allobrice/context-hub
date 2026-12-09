import { readFileSync } from 'node:fs'

/**
 * Secrets lus dans des fichiers (`<VARIABLE>_FILE`) plutôt que dans l'environnement : en
 * production, chaque secret est un fichier monté en lecture seule (voir docs/deploiement.md), qui ne
 * passe ni par `docker inspect`, ni par `/proc/<pid>/environ`, ni par un `.env` à recopier.
 * Les messages d'erreur citent la variable et le chemin, jamais le contenu.
 */

/** Variables secrètes qui acceptent un fichier. */
export const SECRET_VARIABLES = [
  'CONTEXT_HUB_GITHUB_CLIENT_SECRET',
  'CONTEXT_HUB_ENCRYPTION_KEY',
  'CONTEXT_HUB_ENCRYPTION_KEY_PREVIOUS',
] as const

/** Mot de passe de `DATABASE_URL` lu dans un fichier (même fichier que `POSTGRES_PASSWORD_FILE`). */
export const DATABASE_PASSWORD_FILE = 'CONTEXT_HUB_DATABASE_PASSWORD_FILE'

export type ReadSecretFile = (path: string) => string

export const readSecretFile: ReadSecretFile = (path) => readFileSync(path, 'utf8')

type Env = Readonly<Record<string, string | undefined>>

const isSet = (value: string | undefined): value is string =>
  value !== undefined && value.trim() !== ''

function readOne(
  variable: string,
  path: string,
  read: ReadSecretFile,
  issues: string[],
): string | undefined {
  let content: string
  try {
    content = read(path)
  } catch {
    issues.push(`${variable} : fichier illisible (${path})`)
    return undefined
  }
  // Fin de ligne finale (éditeur, `echo`) retirée ; le reste est le secret tel quel.
  const secret = content.replace(/\r?\n$/, '')
  if (secret.trim() === '') {
    issues.push(`${variable} : fichier vide (${path})`)
    return undefined
  }
  return secret
}

/**
 * Environnement où chaque `<VARIABLE>_FILE` renseigné est remplacé par le contenu du fichier. Les
 * deux formes à la fois sont refusées : on ne sait pas laquelle fait foi.
 */
export function resolveSecretFiles(env: Env, read: ReadSecretFile, issues: string[]): Env {
  const resolved: Record<string, string | undefined> = { ...env }
  for (const variable of SECRET_VARIABLES) {
    const path = env[`${variable}_FILE`]
    if (!isSet(path)) continue
    if (isSet(env[variable])) {
      issues.push(`${variable} et ${variable}_FILE : un seul des deux`)
      continue
    }
    resolved[variable] = readOne(`${variable}_FILE`, path.trim(), read, issues)
  }
  return resolved
}

/**
 * `DATABASE_URL` complétée par le mot de passe de `CONTEXT_HUB_DATABASE_PASSWORD_FILE` s'il est
 * renseigné (l'URL ne doit alors pas en porter). Sinon, l'URL inchangée.
 */
export function withDatabasePassword(
  databaseUrl: string,
  env: Env,
  read: ReadSecretFile,
  issues: string[],
): string {
  const path = env[DATABASE_PASSWORD_FILE]
  if (!isSet(path)) return databaseUrl
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    issues.push('DATABASE_URL : URL illisible')
    return databaseUrl
  }
  if (url.password !== '') {
    issues.push(
      `DATABASE_URL porte déjà un mot de passe : le retirer, ou ne pas définir ${DATABASE_PASSWORD_FILE}`,
    )
    return databaseUrl
  }
  const password = readOne(DATABASE_PASSWORD_FILE, path.trim(), read, issues)
  if (password === undefined) return databaseUrl
  // Le setter encode les caractères réservés d'une URL.
  url.password = password
  return url.toString()
}
