import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useRecentlyChanged } from './useRecentlyChanged.ts'

interface Row {
  id: string
  version: string
}

const id = (row: Row) => row.id
const version = (row: Row) => row.version

function setup(initial: readonly Row[] | undefined, durationMs?: number, listKey = 'a') {
  return renderHook(
    (props: { items: readonly Row[] | undefined; listKey: string }) =>
      useRecentlyChanged(props.items, id, version, durationMs, props.listKey),
    { initialProps: { items: initial, listKey } },
  )
}

describe('useRecentlyChanged', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const A = { id: 'a', version: '1' }
  const B = { id: 'b', version: '1' }
  const C = { id: 'c', version: '1' }

  it('ne marque rien au premier rendu', () => {
    const { result } = setup([A, B])
    expect(result.current.size).toBe(0)
  })

  it('marque un nouvel id puis le retire après durationMs', () => {
    const { result, rerender } = setup([A], 1_000)
    rerender({ items: [A, B], listKey: 'a' })
    expect([...result.current]).toEqual(['b'])
    act(() => {
      vi.advanceTimersByTime(999)
    })
    expect(result.current.has('b')).toBe(true)
    act(() => {
      vi.advanceTimersByTime(2)
    })
    expect(result.current.size).toBe(0)
  })

  it('marque un id dont la version a changé', () => {
    const { result, rerender } = setup([A, B])
    rerender({ items: [A, { ...B, version: '2' }], listKey: 'a' })
    expect([...result.current]).toEqual(['b'])
  })

  it('ne marque rien quand seul l’ordre change', () => {
    const { result, rerender } = setup([A, B])
    rerender({ items: [B, A], listKey: 'a' })
    expect(result.current.size).toBe(0)
  })

  it('ne marque rien quand l’identité de la liste change (page, filtre)', () => {
    const { result, rerender } = setup([A], undefined, 'page-1')
    rerender({ items: [B, C], listKey: 'page-2' })
    expect(result.current.size).toBe(0)
    rerender({ items: [B, C, { id: 'd', version: '1' }], listKey: 'page-2' })
    expect([...result.current]).toEqual(['d'])
  })

  it('ne marque rien quand la liste précédente était vide', () => {
    const { result, rerender } = setup([])
    rerender({ items: [A], listKey: 'a' })
    expect(result.current.size).toBe(0)
  })

  it('ignore les rendus sans données (chargement) sans perdre la référence', () => {
    const { result, rerender } = setup([A])
    rerender({ items: undefined, listKey: 'a' })
    rerender({ items: [A, B], listKey: 'a' })
    expect([...result.current]).toEqual(['b'])
  })

  it('annule ses minuteurs au démontage', () => {
    const { rerender, unmount } = setup([A])
    rerender({ items: [A, B], listKey: 'a' })
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
