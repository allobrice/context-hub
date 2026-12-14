import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { MISSION_FIXTURES } from '@mnemo/domain/fixtures/missions.ts'

import type { MissionListQuery } from '../../../../application/ports/MissionRepository.ts'
import { createTestServices } from '../../../../test/renderApp.tsx'
import { AppProviders } from '../../../app/providers/AppProviders.tsx'
import { createQueryClient } from '../../../app/providers/createQueryClient.ts'
import { freshAfterBatch, missionKeys, useMissionList } from './useMissions.ts'

const QUERY: MissionListQuery = { filter: 'all', tags: ['web', 'perf'], repo: null, batchId: null }

describe('useMissionList : clé de cache', () => {
  it('l’ordre des tags ne change pas la clé', () => {
    expect(missionKeys.list(QUERY)).toEqual(missionKeys.list({ ...QUERY, tags: ['perf', 'web'] }))
  })

  it('deux ordres de tags : une seule requête, tags triés', async () => {
    const services = createTestServices()
    const list = vi.spyOn(services.missions, 'list')
    const queryClient = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AppProviders services={services} queryClient={queryClient}>
        {children}
      </AppProviders>
    )
    const first = renderHook(() => useMissionList(QUERY), { wrapper })
    await waitFor(() => {
      expect(first.result.current.isSuccess).toBe(true)
    })
    const second = renderHook(() => useMissionList({ ...QUERY, tags: ['perf', 'web'] }), {
      wrapper,
    })
    expect(second.result.current.data).toBe(first.result.current.data)
    expect(list).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledWith({ ...QUERY, tags: ['perf', 'web'] })
  })
})

describe('freshAfterBatch : détails gardés après une validation en lot', () => {
  it('garde une mission validée, pas sa dépendante si le prérequis est du même lot', async () => {
    const { missions } = createTestServices()
    const dependent = MISSION_FIXTURES.find(({ dependsOn }) => dependsOn.length === 1)
    const prerequisite = dependent?.dependsOn[0]
    if (dependent === undefined || prerequisite === undefined) throw new Error('fixture')
    const [prerequisiteDetail, dependentDetail] = await Promise.all([
      missions.get(prerequisite),
      missions.get(dependent.mission.slug),
    ])
    const result = { validated: [dependentDetail, prerequisiteDetail], conflicts: [], failed: [] }
    expect(freshAfterBatch(result)).toEqual([prerequisite])
    expect(freshAfterBatch({ ...result, validated: [dependentDetail] })).toEqual([
      dependent.mission.slug,
    ])
  })
})
