import { describe, expect, it } from 'vitest'

import type { MissionPrerequisite } from './dependencies.ts'
import { missionFromFields, type MissionCore, type MissionStatus } from './types.ts'
import { toMissionView } from './view.ts'

const SESSION = { userId: 'u-brice', userName: 'Brice', sessionLabel: 'ios-1', repo: null }

const CORE: MissionCore = {
  id: 'm-1',
  slug: 'ios-ecran',
  title: 'Écran iOS',
  summary: 'Implémenter l’écran',
  prompt: '## Objectif',
  priority: 'P2',
  tags: [],
  scope: { kind: 'team', team: 'mobile' },
  origin: { label: 'Lot', batchId: 'b-1', session: SESSION, createdBy: 'u-brice' },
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

const mission = (status: 'draft' | 'ready', validated = false) =>
  missionFromFields(CORE, {
    status,
    validation: validated ? { by: 'u-lead', at: '2026-11-21T08:00:00.000Z' } : null,
    claim: null,
    result: null,
    dropReason: null,
    closedAt: null,
  })

const prereq = (status: MissionStatus): MissionPrerequisite => ({
  slug: 'contrat-api',
  title: 'Contrat API',
  status,
})

describe('toMissionView', () => {
  it('ajoute les prérequis, l’attente et l’approbation, sans rien retirer de la mission', () => {
    const base = mission('ready', true)
    const view = toMissionView(base, [prereq('in_progress')])
    expect(view).toEqual({
      ...base,
      dependsOn: [prereq('in_progress')],
      waiting: true,
      humanApproved: true,
    })
  })

  it('prête dont tous les prérequis sont terminés : pas en attente', () => {
    expect(toMissionView(mission('ready'), [prereq('done')]).waiting).toBe(false)
  })

  it('un brouillon n’est jamais « en attente » (il attend un humain)', () => {
    expect(toMissionView(mission('draft'), [prereq('ready')]).waiting).toBe(false)
  })

  it('créée par une session et non validée : pas approuvée par un humain', () => {
    expect(toMissionView(mission('ready'), []).humanApproved).toBe(false)
  })

  it('conserve le statut précis de la mission (type)', () => {
    const view = toMissionView(mission('ready'), [])
    expect(view.status).toBe('ready')
  })
})
