import { describe, expect, it } from 'vitest'

import { reviewDependencies } from '../missions/dependencies.ts'
import { reviewMission } from '../missions/review.ts'
import { toMissionView } from '../missions/view.ts'
import { countStatuses, toFilterCounts } from '../missions/counts.ts'
import type { Mission } from '../missions/types.ts'
import { MissionSchema } from '../schemas/missions.ts'
import {
  AUDIT_BATCH_ID,
  AUTH_BATCH_ID,
  MISSION_FIXTURES,
  OFFLINE_BATCH_ID,
  fixturePrerequisites,
  type MissionFixture,
} from './missions.ts'
import { DEMO_NOW } from './now.ts'
import { MIGRATION_AUTH_ID } from './workspaces.ts'

const DAY = 24 * 60 * 60 * 1000

function bySlug(slug: string): MissionFixture {
  const fixture = MISSION_FIXTURES.find(({ mission }) => mission.slug === slug)
  if (fixture === undefined) throw new Error(`Fixture absente : ${slug}`)
  return fixture
}

const missions: readonly Mission[] = MISSION_FIXTURES.map(({ mission }) => mission)

describe('fixtures des missions (maquette 31, lot à dépendances, lot « Perf déconnecté »)', () => {
  it('compteurs de la file : 17 à traiter, 11 à valider, 4 prêtes, 3 archivées, 20 en tout', () => {
    const counts = toFilterCounts(countStatuses(missions))
    expect(counts).toEqual({
      todo: 17,
      to_validate: 11,
      ready: 4,
      in_progress: 2,
      archived: 3,
      all: 20,
    })
  })

  it('lot « Perf déconnecté » : 10 à valider (4 P1, 6 P2) qui expirent dans 3 jours', () => {
    const offline = missions.filter((mission) => mission.origin.batchId === OFFLINE_BATCH_ID)
    expect(offline).toHaveLength(10)
    expect(offline.every((mission) => mission.status === 'draft')).toBe(true)
    expect(offline.map((mission) => mission.priority)).toEqual([
      ...Array<string>(4).fill('P1'),
      ...Array<string>(6).fill('P2'),
    ])
    expect(offline[0]?.tags).toEqual(['ilokyou', 'performance'])
    const left = offline.map((mission) => Date.parse(mission.expiresAt) - Date.parse(DEMO_NOW))
    expect(left.every((ms) => ms > 2 * DAY && ms <= 3 * DAY)).toBe(true)
  })

  it('deux lots : l’audit perf (6 missions, maquette 31) et la migration auth (4, workspace)', () => {
    const audit = missions.filter((mission) => mission.origin.batchId === AUDIT_BATCH_ID)
    const auth = missions.filter((mission) => mission.origin.batchId === AUTH_BATCH_ID)
    expect(audit).toHaveLength(6)
    expect(auth).toHaveLength(4)
    expect(audit.every((mission) => mission.workspaceId === null)).toBe(true)
    expect(auth.every((mission) => mission.workspaceId === MIGRATION_AUTH_ID)).toBe(true)
  })

  it('chaque mission est acceptée par les règles du serveur, prérequis compris', () => {
    MISSION_FIXTURES.forEach(({ mission, dependsOn }, index) => {
      const review = reviewMission(
        {
          title: mission.title,
          summary: mission.summary,
          prompt: mission.prompt,
          tags: mission.tags,
          originLabel: mission.origin.label,
          team: mission.scope.kind === 'team' ? mission.scope.team : null,
          codeRef: mission.codeRef,
        },
        'session',
      )
      expect(review.violations, mission.slug).toEqual([])
      // Graphe acyclique par construction : un prérequis est une mission déclarée AVANT.
      const earlier = MISSION_FIXTURES.slice(0, index).map((fixture) => ({
        slug: fixture.mission.slug,
        batchId: fixture.mission.origin.batchId,
        status: fixture.mission.status,
        scope: fixture.mission.scope,
      }))
      expect(
        reviewDependencies(dependsOn, mission.origin.batchId, mission.scope, earlier),
        mission.slug,
      ).toEqual([])
      const view = toMissionView(mission, fixturePrerequisites(mission.slug))
      expect(() => MissionSchema.parse(view)).not.toThrow()
    })
  })

  it('états montrés par le lot : débloquée (journal « unblocked »), en attente d’une mission en cours', () => {
    const web = bySlug('auth-session-web')
    expect(toMissionView(web.mission, fixturePrerequisites('auth-session-web')).waiting).toBe(false)
    expect(web.events.map((event) => event.type)).toContain('unblocked')
    // L'API attendait aussi le contrat : débloquée à sa fin, avant d'être prise.
    const contractDone = bySlug('auth-contrat-session').events.at(-1)?.at
    expect(bySlug('auth-endpoint-session').events.map(({ type, at }) => [type, at])).toEqual(
      expect.arrayContaining([['unblocked', contractDone]]),
    )
    expect(bySlug('auth-endpoint-session').events.map((event) => event.type)).toEqual([
      'created',
      'validated',
      'unblocked',
      'taken',
    ])

    const ios = toMissionView(
      bySlug('auth-session-ios').mission,
      fixturePrerequisites('auth-session-ios'),
    )
    expect(ios).toMatchObject({ status: 'ready', waiting: true, humanApproved: true })
    expect(ios.dependsOn.map(({ slug, status }) => [slug, status])).toEqual([
      ['auth-contrat-session', 'done'],
      ['auth-endpoint-session', 'in_progress'],
    ])
  })

  it('fixturePrerequisites : aucun prérequis pour une mission sans dépendance ou inconnue', () => {
    expect(fixturePrerequisites('perf-lcp-carrousel')).toEqual([])
    expect(fixturePrerequisites('inconnue')).toEqual([])
  })

  it('le journal de chaque mission commence par sa création et suit l’ordre du temps', () => {
    for (const { mission, events } of MISSION_FIXTURES) {
      expect(events[0]?.type).toBe('created')
      const times = events.map((event) => event.at)
      expect([...times].sort()).toEqual(times)
      expect(events.every((event) => event.missionId === mission.id)).toBe(true)
    }
  })
})
