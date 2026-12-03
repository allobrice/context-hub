/**
 * Bout en bout sur un vrai Postgres (SPEC temps réel §5) : une écriture faite par une AUTRE
 * connexion (une CLI, un autre processus) passe par le trigger, `NOTIFY`, `PgListenSource` et le
 * relais, et arrive au client SSE de `/api/events` sous forme de domaines.
 */
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'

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
})
