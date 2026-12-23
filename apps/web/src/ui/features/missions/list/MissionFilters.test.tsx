import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FacetFilter } from './MissionFilters.tsx'
import { toBatchOptions } from './missionParams.ts'

const LONG_LABEL = `Audit ${'très long libellé '.repeat(12)}`.trim()

function renderLotFilter(selected: string | null) {
  const options = toBatchOptions(
    [
      { batchId: 'lot-2', label: 'Audit' },
      { batchId: 'lot-1', label: 'Audit' },
      { batchId: 'lot-long', label: LONG_LABEL },
    ],
    selected,
  )
  const onSelect = vi.fn()
  render(
    <FacetFilter
      name="Lot"
      selection="single"
      allLabel="Tous les lots"
      activeValue={selected}
      options={options}
      isChecked={(value) => value === selected}
      onSelect={onSelect}
      onClear={vi.fn()}
    />,
  )
  return { onSelect }
}

describe('FacetFilter : menu Lot', () => {
  it('identifiant puis origine dans le nom accessible, texte complet en info-bulle', async () => {
    const { onSelect } = renderLotFilter(null)
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    const entry = screen.getByRole('menuitemradio', { name: 'lot-2 · Audit' })
    expect(entry).toHaveAttribute('title', 'lot-2 · Audit')
    expect(screen.getByRole('menuitemradio', { name: 'lot-1 · Audit' })).toBeInTheDocument()
    await userEvent.click(entry)
    expect(onSelect).toHaveBeenCalledWith('lot-2')
  })

  it('libellé long : nom accessible et info-bulle complets sur l’entrée', async () => {
    renderLotFilter(null)
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    expect(screen.getByRole('menuitemradio', { name: `lot-long · ${LONG_LABEL}` })).toHaveAttribute(
      'title',
      `lot-long · ${LONG_LABEL}`,
    )
  })

  it('puce active : l’identifiant seul, texte complet en info-bulle', () => {
    renderLotFilter('lot-1')
    const trigger = screen.getByRole('button', { name: 'Lot : lot-1' })
    expect(trigger.querySelector('[title]')).toHaveAttribute('title', 'Lot : lot-1')
    expect(screen.getByRole('button', { name: 'Retirer le filtre Lot' })).toBeInTheDocument()
  })
})
