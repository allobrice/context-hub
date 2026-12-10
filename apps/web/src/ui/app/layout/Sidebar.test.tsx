import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderApp } from '../../../test/renderApp.tsx'

describe('Sidebar : marque', () => {
  it('affiche la marque décorative à 28 px, le lien garde le nom « Mnémosyne »', async () => {
    renderApp('/')
    const brand = await screen.findByRole('link', { name: /^Mnémosyne/ })
    const mark = brand.querySelector('svg')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark).toHaveAttribute('width', '28')
    // Les rayons (marque B2) à cette taille, plus aucun monogramme texte « ch ».
    expect(mark?.querySelectorAll('line')).toHaveLength(8)
    expect(within(brand).queryByText('ch')).not.toBeInTheDocument()
  })
})
