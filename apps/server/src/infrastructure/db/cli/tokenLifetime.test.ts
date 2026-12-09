import { describe, expect, it } from 'vitest'

import { parseTokenExpiry } from './tokenLifetime.ts'

const NOW = new Date('2026-12-09T10:00:00Z')

describe('parseTokenExpiry', () => {
  it('lit une durée en jours', () => {
    expect(parseTokenExpiry('90d', NOW)?.toISOString()).toBe('2027-03-09T10:00:00.000Z')
    expect(parseTokenExpiry(' 1D ', NOW)?.toISOString()).toBe('2026-12-10T10:00:00.000Z')
  })

  it('lit « never » comme un jeton sans expiration', () => {
    expect(parseTokenExpiry('never', NOW)).toBeNull()
  })

  it.each(['', '0d', '3651d', '90', '-5d', '1.5d', '90h', 'demain'])('refuse « %s »', (value) => {
    expect(parseTokenExpiry(value, NOW)).toBeUndefined()
  })
})
