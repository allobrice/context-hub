import { describe, expect, it } from 'vitest'

import { LiveChangedSchema } from './events.ts'

describe('LiveChangedSchema', () => {
  it('accepte une liste de domaines connus', () => {
    expect(LiveChangedSchema.parse({ domains: ['missions'] })).toEqual({ domains: ['missions'] })
  })

  it('refuse une liste vide, un domaine inconnu et une clé en plus', () => {
    expect(LiveChangedSchema.safeParse({ domains: [] }).success).toBe(false)
    expect(LiveChangedSchema.safeParse({ domains: ['users'] }).success).toBe(false)
    expect(LiveChangedSchema.safeParse({ domains: ['missions'], id: 'x' }).success).toBe(false)
  })
})
