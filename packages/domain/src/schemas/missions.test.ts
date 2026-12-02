import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'

import { MISSION_MAX_DEPENDENCIES } from '../missions/types.ts'
import type { MissionEvent, MissionResult, MissionView } from '../missions/types.ts'
import {
  CreateMissionInputSchema,
  TakeMissionInputSchema,
  type MissionEventSchema,
  type MissionResultSchema,
  type MissionSchema,
} from './missions.ts'

const CREATE = {
  title: 'Contrat API',
  summary: 'Publier le contrat',
  prompt: '## Objectif',
  scope: { kind: 'personal' },
  origin: { label: 'Lot', batchId: 'lot-1' },
  codeRef: { repo: 'av/api', commit: 'abc1234' },
} as const

describe('schémas des missions', () => {
  it('acceptent les types du domaine (typecheck)', () => {
    expectTypeOf<MissionView>().toExtend<z.input<typeof MissionSchema>>()
    expectTypeOf<MissionEvent>().toExtend<z.input<typeof MissionEventSchema>>()
    expectTypeOf<MissionResult>().toExtend<z.input<typeof MissionResultSchema>>()
  })
})

describe('CreateMissionInputSchema : dépendances et workspace', () => {
  it('par défaut : aucune dépendance, aucun workspace', () => {
    const input = CreateMissionInputSchema.parse(CREATE)
    expect(input.dependsOn).toEqual([])
    expect(input.workspace).toBeNull()
  })

  it('accepte des slugs de missions et un slug de workspace', () => {
    const input = CreateMissionInputSchema.parse({
      ...CREATE,
      dependsOn: ['contrat-api', 'auth-2'],
      workspace: 'feature-paiement',
    })
    expect(input).toMatchObject({
      dependsOn: ['contrat-api', 'auth-2'],
      workspace: 'feature-paiement',
    })
  })

  it('borne de transport : le double de la règle, pour que la règle donne un 422 explicite', () => {
    const slugs = (count: number) => Array.from({ length: count }, (_, i) => `m-${String(i)}`)
    const parse = (count: number) =>
      CreateMissionInputSchema.safeParse({ ...CREATE, dependsOn: slugs(count) }).success
    // Au-delà de la règle (reviewDependencies : too-many-dependencies) mais transportable.
    expect(parse(MISSION_MAX_DEPENDENCIES + 1)).toBe(true)
    expect(parse(MISSION_MAX_DEPENDENCIES * 2)).toBe(true)
    expect(parse(MISSION_MAX_DEPENDENCIES * 2 + 1)).toBe(false)
  })

  it('refuse un slug invalide (dépendance ou workspace)', () => {
    expect(
      CreateMissionInputSchema.safeParse({ ...CREATE, dependsOn: ['Pas Un Slug'] }).success,
    ).toBe(false)
    expect(
      CreateMissionInputSchema.safeParse({ ...CREATE, workspace: 'Pas/Un/Slug' }).success,
    ).toBe(false)
  })
})

describe('TakeMissionInputSchema.next : lot et approbation', () => {
  it('par défaut : tous les lots, approbation non exigée', () => {
    const input = TakeMissionInputSchema.parse({ session: 'ios-1', next: {} })
    expect(input.next).toMatchObject({ batch: null, approvedOnly: false })
  })

  it('accepte un lot et le filtre « approuvée par un humain »', () => {
    const input = TakeMissionInputSchema.parse({
      session: 'ios-1',
      next: { batch: 'audit-perf-home-2026-11-25', approvedOnly: true },
    })
    expect(input.next).toMatchObject({ batch: 'audit-perf-home-2026-11-25', approvedOnly: true })
  })

  it('refuse un lot au format invalide', () => {
    const next = { batch: 'lot invalide !' }
    expect(TakeMissionInputSchema.safeParse({ session: 'ios-1', next }).success).toBe(false)
  })
})

describe('TakeMissionInputSchema : slug ou next, pas les deux', () => {
  it('refuse slug et next ensemble (les filtres de next seraient ignorés)', () => {
    const both = { session: 'ios-1', slug: 'contrat-api', next: { approvedOnly: true } }
    expect(TakeMissionInputSchema.safeParse(both).success).toBe(false)
  })

  it('accepte slug seul, next seul, ou aucun des deux', () => {
    for (const input of [{ slug: 'contrat-api' }, { next: {} }, {}]) {
      expect(TakeMissionInputSchema.safeParse({ session: 'ios-1', ...input }).success).toBe(true)
    }
  })
})
