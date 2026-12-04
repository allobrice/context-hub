import { describe, expect, it } from 'vitest'

import { canPurgeBatch, PURGEABLE_STATUSES } from './purge.ts'
import { MISSION_EVENT_TYPES, MISSION_STATUSES, type MissionStatus } from './types.ts'

const batch = (...statuses: MissionStatus[]) => statuses.map((status) => ({ status }))

describe('purge d’un lot de missions', () => {
  it('un lot sans mission visible n’est pas purgeable', () => {
    expect(canPurgeBatch([])).toEqual({ ok: false, reason: 'batch-empty' })
  })

  it('un lot entièrement clos (terminé, abandonné, expiré) est purgeable', () => {
    expect(canPurgeBatch(batch('done', 'dropped', 'expired', 'done'))).toEqual({ ok: true })
  })

  it.each(['draft', 'ready', 'in_progress'] as const)(
    'une mission %s vivante bloque la purge, avec le décompte des vivantes',
    (living) => {
      expect(canPurgeBatch(batch('done', living, 'dropped', living))).toEqual({
        ok: false,
        reason: 'batch-not-closed',
        living: 2,
        status: living,
      })
    },
  )

  it('renvoie le premier statut vivant dans l’ordre du cycle de vie', () => {
    const verdict = canPurgeBatch(batch('in_progress', 'draft'))
    expect(verdict).toMatchObject({ reason: 'batch-not-closed', living: 2, status: 'draft' })
  })

  it('PURGEABLE_STATUSES : exactement les statuts qui ne sont plus vivants', () => {
    expect([...PURGEABLE_STATUSES].sort()).toEqual(['dropped', 'done', 'expired'].sort())
    for (const status of MISSION_STATUSES) {
      expect(canPurgeBatch(batch(status)).ok).toBe(['done', 'dropped', 'expired'].includes(status))
    }
  })

  it('l’événement purged existe dans le journal', () => {
    expect(MISSION_EVENT_TYPES).toContain('purged')
  })
})
