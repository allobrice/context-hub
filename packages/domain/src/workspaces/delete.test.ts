import { describe, expect, it } from 'vitest'

import { canDeleteWorkspace } from './delete.ts'

describe('suppression d’un workspace', () => {
  it('un workspace fermé sans mission vivante est supprimable', () => {
    expect(canDeleteWorkspace({ status: 'closed' }, 0)).toEqual({ ok: true })
  })

  it('un workspace ouvert n’est jamais supprimable, même sans mission', () => {
    expect(canDeleteWorkspace({ status: 'open' }, 0)).toEqual({
      ok: false,
      reason: 'workspace-open',
    })
  })

  it('un workspace fermé qui porte des missions vivantes est refusé, avec le décompte', () => {
    expect(canDeleteWorkspace({ status: 'closed' }, 2)).toEqual({
      ok: false,
      reason: 'workspace-has-live-missions',
      live: 2,
    })
  })

  it('ouvert prime sur missions vivantes', () => {
    expect(canDeleteWorkspace({ status: 'open' }, 3)).toEqual({
      ok: false,
      reason: 'workspace-open',
    })
  })
})
