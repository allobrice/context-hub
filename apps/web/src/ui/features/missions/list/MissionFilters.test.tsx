import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FacetFilter } from './MissionFilters.tsx'
import { facetOptionText, toBatchOptions } from './missionParams.ts'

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
  const active = options.find(({ value }) => value === selected)
  const onSelect = vi.fn()
  render(
    <FacetFilter
      name="Lot"
      selection="single"
      allLabel="Tous les lots"
      activeValue={active === undefined ? null : facetOptionText(active)}
      options={options}
      isChecked={(value) => value === selected}
      onSelect={onSelect}
      onClear={vi.fn()}
    />,
  )
  return { onSelect }
}

describe('FacetFilter : menu Lot', () => {
  it('libellés partagés : identifiant séparé dans le nom accessible, texte complet en info-bulle', async () => {
    const { onSelect } = renderLotFilter(null)
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    const entry = screen.getByRole('menuitemradio', { name: 'Audit · lot-2' })
    expect(entry).toHaveAttribute('title', 'Audit · lot-2')
    expect(screen.getByRole('menuitemradio', { name: 'Audit · lot-1' })).toBeInTheDocument()
    await userEvent.click(entry)
    expect(onSelect).toHaveBeenCalledWith('lot-2')
  })

  it('libellé long : nom accessible et info-bulle complets sur l’entrée', async () => {
    renderLotFilter(null)
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    expect(screen.getByRole('menuitemradio', { name: LONG_LABEL })).toHaveAttribute(
      'title',
      LONG_LABEL,
    )
  })

  it('puce active : identifiant ajouté si le libellé est partagé, texte complet en info-bulle', () => {
    renderLotFilter('lot-1')
    const trigger = screen.getByRole('button', { name: 'Lot : Audit · lot-1' })
    expect(trigger.querySelector('[title]')).toHaveAttribute('title', 'Lot : Audit · lot-1')
    expect(screen.getByRole('button', { name: 'Retirer le filtre Lot' })).toBeInTheDocument()
  })

  it('puce active d’un libellé long : nom accessible complet, croix présente', () => {
    renderLotFilter('lot-long')
    expect(screen.getByRole('button', { name: `Lot : ${LONG_LABEL}` })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retirer le filtre Lot' })).toBeInTheDocument()
  })
})
