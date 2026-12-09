/**
 * Matrice route × canal, sur toutes les mutations du contrat (`openapi.json`, gardé à jour par
 * `openapi.test.ts`) : un jeton d'agent ne fait que les mutations de `AGENT_MUTATIONS`, toute autre
 * mutation est refusée en 403 `HUMAN_CHANNEL_REQUIRED` avant d'atteindre son cas d'usage.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createTestApp, type TestApp } from '../../test/testApp.ts'
import { AGENT_MUTATIONS, isAgentMutation } from './channelPolicy.ts'
import { PUBLIC_AUTH_PATHS } from './routes/auth.ts'

const CONTRACT = fileURLToPath(new URL('../../../openapi.json', import.meta.url))
const MUTATION_METHODS = ['post', 'put', 'patch', 'delete'] as const

const ContractSchema = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) })

/** Mutations du contrat, au format `MÉTHODE /chemin` de `AGENT_MUTATIONS`. */
function contractMutations(): string[] {
  const { paths } = ContractSchema.parse(JSON.parse(readFileSync(CONTRACT, 'utf8')))
  return Object.entries(paths).flatMap(([path, operations]) =>
    MUTATION_METHODS.filter((method) => method in operations).map(
      (method) => `${method.toUpperCase()} ${path}`,
    ),
  )
}

const PUBLIC: ReadonlySet<string> = new Set(PUBLIC_AUTH_PATHS)
const mutations = contractMutations().filter((rule) => !PUBLIC.has(rule.split(' ')[1] ?? ''))
const humanOnly = mutations.filter((rule) => {
  const [method = '', path = ''] = rule.split(' ')
  return !isAgentMutation(method, path)
})

/** Chemin concret : chaque paramètre `{nom}` remplacé par une valeur quelconque. */
const concrete = (path: string) => path.replaceAll(/\{\w+\}/g, 'x')

let api: TestApp

beforeAll(async () => {
  api = await createTestApp()
})

afterAll(() => api.close())

describe('politique de canal', () => {
  it('chaque mutation ouverte aux agents existe dans le contrat', () => {
    for (const rule of AGENT_MUTATIONS) expect(mutations).toContain(rule)
  })

  it('les actions humaines sont bien réservées à l’UI (garde-fou de la liste)', () => {
    for (const rule of [
      'POST /api/missions',
      'PATCH /api/missions/{slug}',
      'POST /api/missions/{slug}/validate',
      'POST /api/missions/{slug}/reject',
      'POST /api/missions/{slug}/reopen',
      'POST /api/missions/{slug}/drop',
      'POST /api/missions/batches/{id}/purge',
      'POST /api/contexts',
      'PUT /api/contexts/{id}/draft',
      'POST /api/contexts/{id}/publish',
      'DELETE /api/workspaces/{slug}',
    ]) {
      expect(humanOnly).toContain(rule)
    }
  })

  it.each(humanOnly)('%s : 403 HUMAN_CHANNEL_REQUIRED avec un jeton d’agent', async (rule) => {
    const [method = '', path = ''] = rule.split(' ')
    const response = await api.request(concrete(path), { method, body: {}, channel: 'agent' })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'HUMAN_CHANNEL_REQUIRED' })
  })

  it.each(humanOnly)('%s : pas refusé pour le canal par la session de l’UI', async (rule) => {
    const [method = '', path = ''] = rule.split(' ')
    const response = await api.request(concrete(path), { method, body: {} })
    const body: unknown = await response.json().catch(() => null)
    expect(body).not.toMatchObject({ code: 'HUMAN_CHANNEL_REQUIRED' })
  })

  it.each([...AGENT_MUTATIONS])('%s : ouvert au jeton d’agent', async (rule) => {
    const [method = '', path = ''] = rule.split(' ')
    // `release` exige la preuve de détention d'une session (testée dans missions.test.ts).
    const input = path.endsWith('/release') ? { session: 'web-1', token: 'chmr_x' } : {}
    const response = await api.request(concrete(path), { method, body: input, channel: 'agent' })
    const body: unknown = await response.json().catch(() => null)
    expect(body).not.toMatchObject({ code: 'HUMAN_CHANNEL_REQUIRED' })
  })

  it('les lectures restent ouvertes au jeton d’agent', async () => {
    const response = await api.request('/api/missions', { channel: 'agent' })
    expect(response.status).toBe(200)
  })
})
