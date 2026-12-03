/**
 * Bout en bout sur un vrai Postgres (SPEC temps réel §5) : une écriture faite par une AUTRE
 * connexion (une CLI, un autre processus) passe par le trigger, `NOTIFY`, `PgListenSource` et le
 * relais, et arrive au client SSE de `/api/events` sous forme de domaines.
 */
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'

import { PROMPT } from '../../../test/missionFixtures.ts'
import { BRICE } from '../../../test/testDatabase.ts'
import { createPostgresLiveApp, type PostgresLiveApp } from '../../../test/postgresLiveApp.ts'

let api: PostgresLiveApp | undefined
let reader: ReadableStreamDefaultReader<Uint8Array> | undefined

afterEach(async () => {
  await reader?.cancel().catch(() => undefined)
  reader = undefined
  await api?.close()
  api = undefined
})

/** Lit le flux jusqu'à ce que `done` soit vrai sur le texte reçu (échec au bout de 10 s). */
async function readUntil(
  stream: ReadableStreamDefaultReader<Uint8Array>,
  done: (text: string) => boolean,
): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 10_000
  while (!done(text)) {
    if (Date.now() > deadline) throw new Error(`Flux incomplet : ${JSON.stringify(text)}`)
    const chunk = await stream.read()
    if (chunk.done) throw new Error(`Flux terminé : ${JSON.stringify(text)}`)
    text += decoder.decode(chunk.value, { stream: true })
  }
  return text
}

describe('GET /api/events sur Postgres', () => {
  it('une écriture d’une autre connexion arrive au client SSE en `changed` avec ses domaines', async () => {
    api = await createPostgresLiveApp()
    const response = await api.request('/api/events')
    expect(response.status).toBe(200)
    if (response.body === null) throw new Error('Corps absent')
    reader = response.body.getReader()
    await readUntil(reader, (text) => text.includes('event: ready'))

    const cli = new pg.Client({ connectionString: api.url })
    await cli.connect()
    try {
      await cli.query(
        `INSERT INTO collections (id, name, description, system, position) VALUES ('cli', 'cli', '', false, 9)`,
      )
    } finally {
      await cli.end()
    }

    const text = await readUntil(reader, (received) => received.includes('event: changed'))
    const changed = /event: changed\ndata: (.*)\n\n/.exec(text)?.[1]
    expect(changed).toBeDefined()
    expect(JSON.parse(changed ?? '')).toEqual({ domains: ['contexts', 'taxonomy'] })
  })

  describe('orchestration des missions (vrais services)', () => {
    const FRONT = 'allovoisins/front'
    const WORKSPACE = 'orchestration-live'
    const SESSION = { session: 'live-1', repo: FRONT }
    const RESULT = {
      summary: 'Fait.',
      deliverables: [{ kind: 'pr' as const, ref: '#1' }],
      metrics: [],
      acceptanceMet: true,
    }
    type MissionInput = Parameters<PostgresLiveApp['missions']['createByHuman']>[1]

    function input(title: string, overrides: Partial<MissionInput> = {}): MissionInput {
      return {
        title,
        summary: 'Une ligne de résumé.',
        prompt: PROMPT,
        priority: 'P2',
        tags: ['perf'],
        scope: { kind: 'team', team: 'allovoisins' },
        origin: { label: 'Orchestration live', batchId: 'batch-live' },
        codeRef: { repo: FRONT, commit: 'abc1234', files: [] },
        linkedContextIds: [],
        workspace: WORKSPACE,
        ...overrides,
      }
    }

    /** Flux ouvert et lecteur d'événements `changed`, sans marge de temps : on attend l'événement. */
    async function openFlow(live: PostgresLiveApp) {
      const response = await live.request('/api/events')
      if (response.body === null) throw new Error('Corps absent')
      reader = response.body.getReader()
      const stream = reader
      await readUntil(stream, (text) => text.includes('event: ready'))
      let buffer = ''
      const domainsOf = (text: string): string[][] =>
        [...text.matchAll(/event: changed\ndata: (.*)\n\n/g)].map((match) => {
          const parsed: unknown = JSON.parse(match[1] ?? '')
          if (
            typeof parsed !== 'object' ||
            parsed === null ||
            !('domains' in parsed) ||
            !Array.isArray(parsed.domains)
          ) {
            throw new Error('Charge changed invalide')
          }
          return parsed.domains.map(String)
        })
      /** Jette tout ce qui est arrivé avant : un changement de `contexts` (écrit par une autre connexion) clôt le bruit des écritures précédentes, Postgres notifiant dans l'ordre de validation. */
      async function settle(): Promise<void> {
        const cli = new pg.Client({ connectionString: live.url })
        await cli.connect()
        const id = `sentinelle-${String(Date.now())}-${String(Math.random()).slice(2)}`
        try {
          await cli.query(
            `INSERT INTO collections (id, name, description, system, position) VALUES ($1, $1, '', false, 9)`,
            [id],
          )
        } finally {
          await cli.end()
        }
        await readUntil(stream, (received) =>
          domainsOf(buffer + received).some((domains) => domains.includes('contexts')),
        )
        buffer = ''
      }
      return {
        settle,
        /** Après `settle`, exécute `action` puis attend un `changed` contenant `domain`. */
        async expectDomain(domain: string, action: () => Promise<unknown>): Promise<void> {
          await settle()
          await action()
          await readUntil(stream, (received) =>
            domainsOf(buffer + received).some((domains) => domains.includes(domain)),
          )
        },
      }
    }

    it('take, complete avec déblocage, approbation et rejet émettent `missions` ; le journal system/mission émet `journal`', async () => {
      const live = await createPostgresLiveApp()
      api = live
      await live.workspaces.create(BRICE, {
        title: 'Orchestration live',
        slug: WORKSPACE,
        goal: 'Suivre le temps réel.',
        repos: [FRONT],
        linkedContextIds: [],
      })
      const prerequisite = (await live.missions.createByHuman(BRICE, input('Prérequis'))).mission
      const dependent = (
        await live.missions.createByHuman(
          BRICE,
          input('Dépendante', { dependsOn: [prerequisite.slug] }),
        )
      ).mission
      const toApprove = (await live.missions.createBySession(BRICE, input('À valider'), SESSION))
        .mission
      const toReject = (await live.missions.createBySession(BRICE, input('À rejeter'), SESSION))
        .mission
      expect(toApprove.status).toBe('draft')
      expect(dependent.waiting).toBe(true)

      const flow = await openFlow(live)

      let token = ''
      await flow.expectDomain('missions', async () => {
        const taken = await live.missions.take(BRICE, { slug: prerequisite.slug }, SESSION)
        if (taken === null) throw new Error('prise attendue')
        token = taken.token
      })
      await flow.expectDomain('missions', () =>
        live.missions.complete(BRICE, prerequisite.slug, { ...SESSION, token }, RESULT),
      )
      const unblocked = (await live.missions.get(BRICE, dependent.slug)).mission
      expect(unblocked.waiting).toBe(false)
      await flow.expectDomain('missions', () => live.missions.validate(BRICE, toApprove.slug))
      await flow.expectDomain('missions', () =>
        live.missions.reject(BRICE, toReject.slug, 'hors sujet'),
      )
      // Prise de la dépendante : la transition écrit son entrée `system/mission` au journal.
      await flow.expectDomain('journal', () =>
        live.missions.take(BRICE, { slug: dependent.slug }, SESSION),
      )
    })

    it('une écriture directe dans mission_dependencies émet `missions` (trigger propre)', async () => {
      const live = await createPostgresLiveApp()
      api = live
      await live.workspaces.create(BRICE, {
        title: 'Orchestration live',
        slug: WORKSPACE,
        goal: 'Suivre le temps réel.',
        repos: [FRONT],
        linkedContextIds: [],
      })
      const prerequisite = (await live.missions.createByHuman(BRICE, input('Prérequis'))).mission
      await live.missions.createByHuman(
        BRICE,
        input('Dépendante', { dependsOn: [prerequisite.slug] }),
      )
      const flow = await openFlow(live)

      const cli = new pg.Client({ connectionString: live.url })
      await cli.connect()
      try {
        await flow.expectDomain('missions', () => cli.query('DELETE FROM mission_dependencies'))
      } finally {
        await cli.end()
      }
    })
  })
})
