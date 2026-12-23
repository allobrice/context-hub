import { describe, expect, it } from 'vitest'

import { isHumanApproved } from './approval.ts'
import { missionFromFields, type Mission, type MissionCore } from './types.ts'

const SESSION = { userId: 'u-brice', userName: 'Brice', sessionLabel: 'ios-1', repo: null }

function core(session: MissionCore['origin']['session']): MissionCore {
  return {
    id: 'm-1',
    slug: 'ios-ecran',
    title: 'Écran iOS',
    summary: 'Implémenter l’écran',
    prompt: '## Objectif',
    priority: 'P2',
    tags: [],
    scope: { kind: 'team', team: 'mobile' },
    origin: { label: 'Lot', batchId: 'b-1', session, createdBy: 'u-brice' },
    codeRef: { repo: 'allo/ios', commit: 'abc1234', files: [] },
    freshness: null,
    linkedContextIds: [],
    workspaceId: null,
    suspicious: false,
    createdAt: '2026-11-20T10:00:00.000Z',
    batchedAt: null,
    expiresAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
  }
}

const VALIDATION = { by: 'u-lead', at: '2026-11-21T08:00:00.000Z' }

function ready(session: MissionCore['origin']['session'], validated: boolean): Mission {
  return missionFromFields(core(session), {
    status: 'ready',
    validation: validated ? VALIDATION : null,
    claim: null,
    result: null,
    dropReason: null,
    closedAt: null,
  })
}

describe('isHumanApproved', () => {
  it('une mission validée par un humain est approuvée', () => {
    expect(isHumanApproved(ready(SESSION, true))).toBe(true)
  })

  it('une mission créée par une session et non validée ne l’est pas', () => {
    expect(isHumanApproved(ready(SESSION, false))).toBe(false)
  })

  it('une mission créée par un humain (sans session) l’est sans validation', () => {
    expect(isHumanApproved(ready(null, false))).toBe(true)
  })

  it('une mission à valider créée par une session ne l’est pas', () => {
    const draft = missionFromFields(core(SESSION), {
      status: 'draft',
      validation: null,
      claim: null,
      result: null,
      dropReason: null,
      closedAt: null,
    })
    expect(isHumanApproved(draft)).toBe(false)
  })
})
