import { describe, expect, it } from 'vitest'

import {
  MISSION_EVENT_DETAILS,
  freshnessChangedCount,
  isClaimExpiry,
  isReopenAfterExpiry,
  isValidationWithdrawal,
} from './eventDetails.ts'
import { applyEdit } from './lifecycle.ts'
import { MISSION_FIXTURES } from '../fixtures/missions.ts'

describe('détails des événements : écriture et relecture', () => {
  it('freshnessChangedCount relit ce que MISSION_EVENT_DETAILS.freshness écrit', () => {
    for (const count of [0, 1, 2, 50]) {
      const detail = MISSION_EVENT_DETAILS.freshness(count)
      expect(freshnessChangedCount({ type: 'freshness', detail })).toBe(count)
    }
  })

  it('freshnessChangedCount : null hors fraîcheur, sans détail ou détail illisible', () => {
    const detail = MISSION_EVENT_DETAILS.freshness(2)
    expect(freshnessChangedCount({ type: 'taken', detail })).toBeNull()
    expect(freshnessChangedCount({ type: 'freshness', detail: null })).toBeNull()
    expect(freshnessChangedCount({ type: 'freshness', detail: '2 fichiers' })).toBeNull()
  })

  it('unblocked : détail fixe, distinct des autres', () => {
    expect(MISSION_EVENT_DETAILS.unblocked).toBe('prérequis terminés')
    expect(MISSION_EVENT_DETAILS.unblocked).not.toBe(MISSION_EVENT_DETAILS.claimExpired)
  })

  it('isReopenAfterExpiry : réouverture d’une expirée seulement', () => {
    const detail = MISSION_EVENT_DETAILS.reopenedAfterExpiry
    expect(isReopenAfterExpiry({ type: 'reopened', detail })).toBe(true)
    expect(isReopenAfterExpiry({ type: 'reopened', detail: null })).toBe(false)
    expect(isReopenAfterExpiry({ type: 'released', detail })).toBe(false)
  })

  it('isClaimExpiry : libération par échéance seulement', () => {
    const detail = MISSION_EVENT_DETAILS.claimExpired
    expect(isClaimExpiry({ type: 'released', detail })).toBe(true)
    expect(isClaimExpiry({ type: 'released', detail: 'forcée' })).toBe(false)
    expect(isClaimExpiry({ type: 'released', detail: null })).toBe(false)
    expect(isClaimExpiry({ type: 'dropped', detail })).toBe(false)
  })

  it('isValidationWithdrawal relit le détail qu’écrit applyEdit sur une mission validée', () => {
    const fixture = MISSION_FIXTURES.find(({ mission }) => mission.slug === 'perf-lcp-carrousel')
    if (fixture?.mission.status !== 'ready') throw new Error('fixture prête attendue')
    const { mission } = fixture
    const edit = {
      ...mission,
      title: `${mission.title} (révisé)`,
      batchId: mission.origin.batchId,
    }
    const applied = applyEdit(mission, edit, 'brice', new Date('2026-11-23T12:00:00Z'))
    expect(applied?.event.detail).toBe('titre (validation retirée)')
    expect(applied && isValidationWithdrawal(applied.event)).toBe(true)

    const draft = applyEdit({ ...mission, validation: null }, edit, 'brice', new Date())
    expect(draft && isValidationWithdrawal(draft.event)).toBe(false)
    expect(isValidationWithdrawal({ type: 'edited', detail: null })).toBe(false)
    expect(
      isValidationWithdrawal({
        type: 'rejected',
        detail: MISSION_EVENT_DETAILS.validationWithdrawn,
      }),
    ).toBe(false)
  })
})
