import { describe, expect, it } from 'vitest'

import { MissionConflictError, MissionTransitionError } from '@mnemo/domain/missions/errors.ts'

import { UnauthorizedError } from '../errors.ts'
import { validateMissions } from './validateMissions.ts'

/** Faux dépôt : chaque slug a son issue, les appels sont tracés dans l'ordre. */
function fakeMissions(outcomes: Readonly<Record<string, Error | undefined>>) {
  const calls: [string, string | undefined][] = []
  return {
    calls,
    validate(slug: string, expectedUpdatedAt?: string): Promise<string> {
      calls.push([slug, expectedUpdatedAt])
      const error = outcomes[slug]
      return error === undefined ? Promise.resolve(`${slug} validée`) : Promise.reject(error)
    },
  }
}

const item = (slug: string) => ({ slug, updatedAt: `${slug}@t0` })

describe('validateMissions', () => {
  it('valide une par une, avec la garde de chaque mission, dans l’ordre', async () => {
    const missions = fakeMissions({})
    const seen: string[] = []
    const result = await validateMissions(missions, [item('a'), item('b')], (d) => seen.push(d))
    expect(missions.calls).toEqual([
      ['a', 'a@t0'],
      ['b', 'b@t0'],
    ])
    expect(result).toEqual({ validated: ['a validée', 'b validée'], conflicts: [], failed: [] })
    expect(seen).toEqual(['a validée', 'b validée'])
  })

  it('un conflit ne bloque pas les suivantes : il est rendu à part', async () => {
    const missions = fakeMissions({ b: new MissionConflictError('b', 'b@t1') })
    const result = await validateMissions(missions, [item('a'), item('b'), item('c')])
    expect(result.validated).toEqual(['a validée', 'c validée'])
    expect(result.conflicts).toEqual(['b'])
    expect(result.failed).toEqual([])
  })

  it('un autre refus est rendu avec son erreur', async () => {
    const refusal = new MissionTransitionError({
      command: 'validate',
      status: 'ready',
      rejection: 'invalid-status',
    })
    const result = await validateMissions(fakeMissions({ a: refusal }), [item('a')])
    expect(result.failed).toEqual([{ slug: 'a', error: refusal }])
  })

  it('une session expirée arrête le lot', async () => {
    const missions = fakeMissions({ a: new UnauthorizedError() })
    await expect(validateMissions(missions, [item('a'), item('b')])).rejects.toBeInstanceOf(
      UnauthorizedError,
    )
    expect(missions.calls).toHaveLength(1)
  })
})
