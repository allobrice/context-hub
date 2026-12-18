/**
 * Serveur Mnémosyne réel pour la suite de contrat HTTP, lancé en PROCESSUS ENFANT (le front
 * n'importe jamais le code serveur) : seed d'une base modèle une fois, puis un serveur par test
 * sur une copie neuve de cette base (`CREATE DATABASE … TEMPLATE`), à l'écoute d'un port libre de
 * 127.0.0.1. Le Postgres vient du `globalSetup` (`postgresGlobalSetup.ts`).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import pg from 'pg'
import { inject } from 'vitest'

declare module 'vitest' {
  export interface ProvidedContext {
    /** URL d'un rôle autorisé à créer des bases. */
    postgresAdminUrl: string
  }
}

const SERVER_DIR = join(import.meta.dirname, '../../../server')
const TSX = join(SERVER_DIR, 'node_modules/.bin/tsx')
const START_TIMEOUT_MS = 15_000

export interface SeededTemplate {
  /** Base modèle (nom généré ici : lettres, chiffres et `_` seulement). */
  readonly database: string
  /** Jeton de dev du seed, propre à cette base temporaire. */
  readonly token: string
}

export interface RunningServer {
  readonly baseUrl: string
  readonly stop: () => Promise<void>
}

function run(args: readonly string[], env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(TSX, [...args], {
    cwd: SERVER_DIR,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/** Attend sur stdout une ligne qui satisfait `match` ; rejette si le processus s'arrête avant. */
function waitForOutput(
  child: ChildProcess,
  match: (output: string) => string | null,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => {
      reject(new Error(`Serveur de test muet après ${START_TIMEOUT_MS} ms :\n${output}`))
    }, START_TIMEOUT_MS)
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      const found = match(output)
      if (found !== null) {
        clearTimeout(timer)
        resolve(found)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('exit', (code: number | null) => {
      clearTimeout(timer)
      reject(new Error(`Processus serveur arrêté (code ${String(code)}) :\n${output}`))
    })
  })
}

async function asAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: inject('postgresAdminUrl') })
  await client.connect()
  try {
    await client.query(statement)
  } finally {
    await client.end()
  }
}

function databaseUrl(database: string): string {
  const url = new URL(inject('postgresAdminUrl'))
  url.pathname = `/${database}`
  return url.toString()
}

const newDatabaseName = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`

/** Base de démo seedée une fois pour toute la suite. */
export async function seedTemplate(): Promise<SeededTemplate> {
  const database = newDatabaseName('contract_template')
  await asAdmin(`CREATE DATABASE ${database}`)
  const seed = run(['src/infrastructure/db/cli/seed.ts'], { DATABASE_URL: databaseUrl(database) })
  const token = await waitForOutput(seed, (output) => /mnemo_[\w-]+/.exec(output)?.[0] ?? null)
  await new Promise((resolve) => seed.once('close', resolve))
  return { database, token }
}

/** Un serveur sur une copie neuve de la base modèle (état identique à chaque test). */
export async function startServer(
  template: SeededTemplate,
  env: NodeJS.ProcessEnv = {},
): Promise<RunningServer> {
  const database = newDatabaseName('contract_run')
  await asAdmin(`CREATE DATABASE ${database} TEMPLATE ${template.database}`)
  const child = run(['src/main.ts'], {
    DATABASE_URL: databaseUrl(database),
    MNEMO_HOST: '127.0.0.1',
    MNEMO_PORT: '0',
    ...env,
  })
  const baseUrl = await waitForOutput(child, (output) => {
    const listening = /"event":"server\.listening","url":"(http:\/\/[^"]+)"/.exec(output)
    return listening?.[1] ?? null
  })
  return {
    baseUrl,
    stop: () =>
      new Promise((resolve) => {
        child.once('close', () => {
          void asAdmin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).then(resolve, resolve)
        })
        child.kill('SIGTERM')
      }),
  }
}

export function removeTemplate(template: SeededTemplate): Promise<void> {
  return asAdmin(`DROP DATABASE IF EXISTS ${template.database} WITH (FORCE)`)
}

/** Origine du front attendue par le serveur de test (défaut de `MNEMO_WEB_ORIGIN`). */
export const WEB_ORIGIN = 'http://localhost:5173'

/**
 * Clé de chiffrement de test (32 octets en base64) : le webhook Teams d'un workspace ne s'enregistre
 * pas sans clé. Jamais une clé réelle.
 */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

/** Variables d'un serveur qui accepte la connexion de dev (session cookie de l'UI). */
export const DEV_LOGIN_ENV = {
  MNEMO_AUTH_DEV_LOGIN: '1',
  MNEMO_WEB_ORIGIN: WEB_ORIGIN,
} as const

/**
 * `fetch` d'un navigateur sur le front : garde le cookie de session et envoie l'`Origin` du front,
 * comme pour une requête de même origine.
 */
export function browserFetch(): typeof globalThis.fetch {
  let cookie: string | null = null
  return async (info, init) => {
    const request = new Request(info, init)
    const headers = new Headers(request.headers)
    headers.set('Origin', WEB_ORIGIN)
    headers.set('Sec-Fetch-Site', 'same-origin')
    if (cookie !== null) headers.set('Cookie', cookie)
    const response = await globalThis.fetch(new Request(request, { headers }))
    const setCookie = response.headers.get('Set-Cookie')
    if (setCookie !== null) {
      const pair = setCookie.split(';')[0] ?? ''
      cookie = pair.endsWith('=') ? null : pair
    }
    return response
  }
}
