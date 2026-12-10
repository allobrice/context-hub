import { z } from 'zod'

import {
  readSecretFile,
  resolveSecretFiles,
  withDatabasePassword,
  type ReadSecretFile,
} from './secretFiles.ts'

/**
 * Configuration du serveur, lue une fois au démarrage et validée : une valeur invalide arrête le
 * démarrage avec un message clair plutôt qu'un comportement dégradé.
 */
const optional = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()))

const EnvSchema = z.object({
  /** Base Postgres (`postgres://utilisateur:mot-de-passe@hôte:port/base`). */
  DATABASE_URL: z
    .string({ error: 'requise (ex. postgres://context_hub:…@127.0.0.1:5432/context_hub)' })
    .min(1),
  /**
   * Écoute locale par défaut (dev) : jamais exposé sur le réseau sans le décider. Dans le conteneur,
   * `0.0.0.0` : le port n'est publié que sur `127.0.0.1` de l'hôte (docker-compose.yml).
   */
  MNEMO_HOST: z.string().min(1).default('127.0.0.1'),
  /** 0 : port libre choisi par le système (tests), lu dans la ligne `server.listening`. */
  MNEMO_PORT: z.coerce.number().int().min(0).max(65_535).default(8787),
  /** Seule origine autorisée par CORS : le front. */
  MNEMO_WEB_ORIGIN: z.url().default('http://localhost:5173'),
  MNEMO_WORKSPACE_NAME: z.string().min(1).default('Espace AlloVoisins'),
  /**
   * Noms d'hôte acceptés dans `Host` sur `/api` et `/mcp`, séparés par des virgules (DNS rebinding,
   * requêtes adressées à un autre nom). Défaut : celui du front, ou les noms loopback en local.
   */
  MNEMO_ALLOWED_HOSTS: optional,
  /** GitHub App de connexion de l'UI : les trois ensemble, avec la clé de chiffrement. */
  MNEMO_GITHUB_CLIENT_ID: optional,
  MNEMO_GITHUB_CLIENT_SECRET: optional,
  /** Org dont il faut être membre actif (ex. `AlloVoisins`). */
  MNEMO_GITHUB_ORG: optional,
  /** Slug d'une team de l'org à laquelle restreindre l'accès (facultatif). */
  MNEMO_GITHUB_TEAM: optional,
  MNEMO_GITHUB_URL: z.url().default('https://github.com'),
  MNEMO_GITHUB_API_URL: z.url().default('https://api.github.com'),
  /** Comptes existants à rattacher au premier login : `brice=allobrice,…` (identifiant=login). */
  MNEMO_GITHUB_LINKS: z.string().default(''),
  /** Clé AES-256 (32 octets en base64) des refresh tokens GitHub stockés : `openssl rand -base64 32`. */
  MNEMO_ENCRYPTION_KEY: optional,
  /**
   * Rotation de la clé : anciennes clés (base64, séparées par des virgules), acceptées en lecture
   * seulement. La vérification horaire rechiffre chaque refresh token avec la clé courante.
   */
  MNEMO_ENCRYPTION_KEY_PREVIOUS: optional,
  /** `1` : connexion de dev sans GitHub (`POST /api/auth/dev-login`), front en http loopback seulement. */
  MNEMO_AUTH_DEV_LOGIN: z.enum(['', '0', '1', 'false', 'true']).default(''),
})

export interface GitHubAuthConfig {
  readonly clientId: string
  readonly clientSecret: string
  readonly org: string
  readonly team: string | null
  readonly webUrl: string
  readonly apiUrl: string
}

export interface ServerConfig {
  readonly databaseUrl: string
  readonly host: string
  readonly port: number
  readonly webOrigin: string
  readonly workspaceName: string
  readonly allowedHosts: readonly string[]
  /** null : connexion GitHub non configurée. */
  readonly github: GitHubAuthConfig | null
  /** Login GitHub (minuscules) → identifiant d'un compte existant. */
  readonly githubLinks: ReadonlyMap<string, string>
  readonly encryptionKey: Buffer | null
  /** Anciennes clés, pour déchiffrer pendant une rotation (jamais pour chiffrer). */
  readonly previousEncryptionKeys: readonly Buffer[]
  readonly devLogin: boolean
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const KEY_BYTES = 32
const LINK = /^([\w.-]+)=([A-Za-z0-9-]+)$/

type Env = z.infer<typeof EnvSchema>

function parseLinks(raw: string, issues: string[]): Map<string, string> {
  const links = new Map<string, string>()
  for (const entry of raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const match = LINK.exec(entry)
    if (!match?.[1] || !match[2]) {
      issues.push(`MNEMO_GITHUB_LINKS : « ${entry} » attendu identifiant=login`)
      continue
    }
    links.set(match[2].toLowerCase(), match[1])
  }
  return links
}

function parseKey(
  raw: string | undefined,
  issues: string[],
  variable = 'MNEMO_ENCRYPTION_KEY',
): Buffer | null {
  if (raw === undefined) return null
  const key = Buffer.from(raw, 'base64')
  if (key.length !== KEY_BYTES) {
    issues.push(`${variable} : ${KEY_BYTES} octets en base64 attendus`)
    return null
  }
  return key
}

function parsePreviousKeys(
  raw: string | undefined,
  current: Buffer | null,
  issues: string[],
): Buffer[] {
  if (raw === undefined) return []
  if (current === null) {
    issues.push(
      'MNEMO_ENCRYPTION_KEY_PREVIOUS : sans MNEMO_ENCRYPTION_KEY (la nouvelle clé)',
    )
    return []
  }
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => parseKey(part, issues, 'MNEMO_ENCRYPTION_KEY_PREVIOUS') ?? [])
}

function parseGitHub(data: Env, hasKey: boolean, issues: string[]): GitHubAuthConfig | null {
  const { MNEMO_GITHUB_CLIENT_ID: clientId, MNEMO_GITHUB_CLIENT_SECRET: clientSecret } =
    data
  const org = data.MNEMO_GITHUB_ORG
  if (clientId === undefined && clientSecret === undefined && org === undefined) return null
  if (clientId === undefined || clientSecret === undefined || org === undefined || !hasKey) {
    issues.push(
      'Connexion GitHub : MNEMO_GITHUB_CLIENT_ID, MNEMO_GITHUB_CLIENT_SECRET, ' +
        'MNEMO_GITHUB_ORG et MNEMO_ENCRYPTION_KEY vont ensemble',
    )
    return null
  }
  return {
    clientId,
    clientSecret,
    org,
    team: data.MNEMO_GITHUB_TEAM ?? null,
    webUrl: new URL(data.MNEMO_GITHUB_URL).origin,
    apiUrl: new URL(data.MNEMO_GITHUB_API_URL).origin,
  }
}

/** @throws Error listant les variables invalides */
export function readServerConfig(
  env: NodeJS.ProcessEnv = process.env,
  read: ReadSecretFile = readSecretFile,
): ServerConfig {
  const issues: string[] = []
  const resolved = resolveSecretFiles(env, read, issues)
  const parsed = EnvSchema.safeParse(resolved)
  if (!parsed.success) {
    issues.push(...parsed.error.issues.map((issue) => `${issue.path.join('.')} : ${issue.message}`))
    throw new Error(`Configuration invalide\n${issues.join('\n')}`)
  }
  const { data } = parsed
  const databaseUrl = withDatabasePassword(data.DATABASE_URL, env, read, issues)
  const web = new URL(data.MNEMO_WEB_ORIGIN)
  const encryptionKey = parseKey(data.MNEMO_ENCRYPTION_KEY, issues)
  const previousEncryptionKeys = parsePreviousKeys(
    data.MNEMO_ENCRYPTION_KEY_PREVIOUS,
    encryptionKey,
    issues,
  )
  const github = parseGitHub(data, encryptionKey !== null, issues)
  const githubLinks = parseLinks(data.MNEMO_GITHUB_LINKS, issues)
  const devLogin =
    data.MNEMO_AUTH_DEV_LOGIN === '1' || data.MNEMO_AUTH_DEV_LOGIN === 'true'
  if (devLogin && (web.protocol !== 'http:' || !LOOPBACK.has(web.hostname))) {
    issues.push(
      'MNEMO_AUTH_DEV_LOGIN : réservé au dev, avec MNEMO_WEB_ORIGIN en http loopback',
    )
  }
  const loopback = LOOPBACK.has(web.hostname)
  if (web.protocol !== 'https:' && !loopback) {
    issues.push(
      'MNEMO_WEB_ORIGIN : HTTPS obligatoire hors de la machine locale (cookies Secure, jetons en clair sinon)',
    )
  }
  const allowedHosts =
    data.MNEMO_ALLOWED_HOSTS?.split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean) ?? (loopback ? [...LOOPBACK] : [web.hostname])
  if (!allowedHosts.includes(web.hostname)) {
    issues.push(
      `MNEMO_ALLOWED_HOSTS : doit contenir ${web.hostname}, l'hôte du front (MNEMO_WEB_ORIGIN)`,
    )
  }
  if (issues.length > 0) throw new Error(`Configuration invalide\n${issues.join('\n')}`)
  return {
    databaseUrl,
    host: data.MNEMO_HOST,
    port: data.MNEMO_PORT,
    webOrigin: web.origin,
    workspaceName: data.MNEMO_WORKSPACE_NAME,
    allowedHosts,
    github,
    githubLinks,
    encryptionKey,
    previousEncryptionKeys,
    devLogin,
  }
}
