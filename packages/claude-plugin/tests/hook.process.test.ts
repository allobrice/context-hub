/**
 * `scripts/hook.mjs` lancé comme le fait Claude Code : `node hook.mjs <événement>`, entrée JSON sur
 * stdin, sortie sur stdout, contre un petit serveur HTTP de test (et contre un serveur absent).
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { writeMissionState, writeState, writeWorkerState } from '../scripts/lib/state.mjs'

const HOOK = join(import.meta.dirname, '../scripts/hook.mjs')
const SESSION = 'cccc3333-0000-4000-8000-000000000003'
const ROOT = '/home/dev/front'

let dataDir: string
let server: Server | null
let received: { path: string; authorization: string | undefined; body: string }[]

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'mnemo-hook-'))
  server = null
  received = []
  writeState(dataDir, SESSION, {
    version: 1,
    workspace: 'migration-auth',
    label: 'web-2',
    repo: 'allovoisins/front',
    repoRoot: ROOT,
    cursor: 49,
    joinedAt: '2026-11-23T10:00:00.000Z',
  })
})

afterEach(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  const current = server
  if (current) await new Promise((resolve) => current.close(resolve))
})

/** Serveur de test : `check-write` refuse tout fichier de `apps/web/src/auth/`. */
async function startServer(): Promise<string> {
  const current = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      received.push({ path: request.url ?? '', authorization: request.headers.authorization, body })
      const blocked = body.includes('apps/web/src/auth/')
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify(
          blocked
            ? {
                allowed: false,
                holder: { sessionLabel: 'web-1', userName: 'Brice' },
                claim: {
                  area: 'apps/web/src/auth/**',
                  repo: 'allovoisins/front',
                  expiresAt: '2026-11-23T10:34:00.000Z',
                  holder: { sessionLabel: 'web-1', userName: 'Brice' },
                },
              }
            : { allowed: true, holder: null, claim: null },
        ),
      )
    })
  })
  server = current
  await new Promise<void>((resolve) => current.listen(0, '127.0.0.1', resolve))
  const address = current.address()
  if (address === null || typeof address === 'string') throw new Error('adresse inattendue')
  return `http://127.0.0.1:${address.port}`
}

function runHook(
  event: string,
  stdin: string,
  env: Record<string, string>,
  nodeArgs: string[] = [],
) {
  return new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, HOOK, event], {
      env: { PATH: process.env.PATH ?? '', CLAUDE_PLUGIN_DATA: dataDir, ...env },
    })
    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ code, stdout })
    })
    child.stdin.end(stdin)
  })
}

const preToolUse = (file: string) =>
  JSON.stringify({
    session_id: SESSION,
    cwd: ROOT,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: file, old_string: 'a', new_string: 'b' },
  })

describe('hook.mjs (processus)', () => {
  it('PreToolUse : refus JSON sur stdout, code 0, jeton envoyé', async () => {
    const url = await startServer()
    const { code, stdout } = await runHook(
      'PreToolUse',
      preToolUse(`${ROOT}/apps/web/src/auth/useSession.ts`),
      {
        MNEMO_URL: url,
        MNEMO_TOKEN: 'mnemo_test',
      },
    )
    expect(code).toBe(0)
    const output: unknown = JSON.parse(stdout)
    expect(output).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    })
    expect(received[0]).toMatchObject({
      path: '/api/workspaces/migration-auth/check-write',
      authorization: 'Bearer mnemo_test',
    })
  })

  it('PreToolUse permis : aucune sortie', async () => {
    const url = await startServer()
    const { code, stdout } = await runHook('PreToolUse', preToolUse(`${ROOT}/README.md`), {
      MNEMO_URL: url,
      MNEMO_TOKEN: 'mnemo_test',
    })
    expect(code).toBe(0)
    expect(stdout).toBe('')
  })

  it('serveur absent : fail-open (avertissement, pas de refus) en moins de 5 s', async () => {
    const start = Date.now()
    const { code, stdout } = await runHook(
      'PreToolUse',
      preToolUse(`${ROOT}/apps/web/src/auth/a.ts`),
      {
        MNEMO_URL: 'http://127.0.0.1:59999',
        MNEMO_TOKEN: 'mnemo_test',
      },
    )
    expect(code).toBe(0)
    expect(stdout).toContain(
      '"systemMessage":"mnemo : écriture de apps/web/src/auth/a.ts non vérifiée',
    )
    expect(stdout).not.toContain('deny')
    expect(stdout).toContain('connexion refusée')
    expect(Date.now() - start).toBeLessThan(5000)
  })

  it('UserPromptExpansion d’une autre commande : code 0, aucune sortie, aucun appel', async () => {
    const url = await startServer()
    const stdin = JSON.stringify({
      session_id: SESSION,
      cwd: ROOT,
      hook_event_name: 'UserPromptExpansion',
      expansion_type: 'slash_command',
      command_name: 'mnemo:next',
      command_args: 'perf',
      command_source: 'plugin',
      prompt: '/mnemo:next perf',
    })
    const result = await runHook('UserPromptExpansion', stdin, {
      MNEMO_URL: url,
      MNEMO_TOKEN: 'mnemo_test',
    })
    expect(result).toEqual({ code: 0, stdout: '' })
    expect(received).toEqual([])
  })

  it('panne avant l’appel du handler (fetch absent) : code 0, avertissement JSON', async () => {
    const withoutFetch = ['--import', 'data:text/javascript,delete globalThis.fetch']
    const prompt = JSON.stringify({ session_id: SESSION, cwd: ROOT, prompt: 'suite' })
    const result = await runHook('UserPromptSubmit', prompt, {}, withoutFetch)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      JSON.stringify({ systemMessage: 'mnemo : erreur du hook (ReferenceError).' }),
    )
    const closed = await runHook(
      'PreToolUse',
      preToolUse(`${ROOT}/a.ts`),
      { MNEMO_FAIL_MODE: 'closed' },
      withoutFetch,
    )
    expect(closed.code).toBe(0)
    expect(closed.stdout).toContain('"permissionDecision":"deny"')
  })

  it('entrée illisible ou événement inconnu : code 0, aucune sortie', async () => {
    expect(await runHook('PreToolUse', 'pas du json', {})).toEqual({ code: 0, stdout: '' })
    expect(await runHook('Inconnu', preToolUse('/x'), {})).toEqual({ code: 0, stdout: '' })
  })

  it('Stop sans mode ouvrier, ou en panne : code 0, aucune sortie (la session s’arrête)', async () => {
    const stop = JSON.stringify({ session_id: SESSION, cwd: ROOT, stop_hook_active: false })
    expect(await runHook('Stop', stop, {})).toEqual({ code: 0, stdout: '' })
    writeWorkerState(dataDir, SESSION, {
      version: 1,
      batch: 'badge-verifie',
      tag: 'web',
      label: 'web-2',
      repo: 'allovoisins/front',
      consentAt: new Date().toISOString(),
    })
    const withoutFetch = ['--import', 'data:text/javascript,delete globalThis.fetch']
    expect(await runHook('Stop', stop, {}, withoutFetch)).toEqual({ code: 0, stdout: '' })
  })
  it('PostToolUse : heartbeat de la mission tenue, sans sortie ; en panne, code 0 sans sortie', async () => {
    const toolUse = JSON.stringify({
      session_id: SESSION,
      cwd: ROOT,
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
    })
    const url = await startServer()
    const env = { MNEMO_URL: url, MNEMO_TOKEN: 'mnemo_test' }
    expect(await runHook('PostToolUse', toolUse, env)).toEqual({ code: 0, stdout: '' })
    expect(received).toEqual([])
    const holdSince = (minutes: number): void => {
      writeMissionState(dataDir, SESSION, {
        version: 1,
        slug: 'perf-lcp-carrousel',
        token: 'chmr_secret-token',
        label: 'web-2',
        repo: 'allovoisins/front',
        takenAt: new Date(Date.now() - minutes * 60_000).toISOString(),
      })
    }
    holdSince(6)
    expect(await runHook('PostToolUse', toolUse, env)).toEqual({ code: 0, stdout: '' })
    expect(received.map((request) => request.path)).toEqual([
      '/api/missions/perf-lcp-carrousel/heartbeat',
    ])
    // Heartbeat dû, mais `fetch` absent : le hook échoue en silence.
    holdSince(6)
    const withoutFetch = ['--import', 'data:text/javascript,delete globalThis.fetch']
    expect(await runHook('PostToolUse', toolUse, env, withoutFetch)).toEqual({
      code: 0,
      stdout: '',
    })
  })
})
