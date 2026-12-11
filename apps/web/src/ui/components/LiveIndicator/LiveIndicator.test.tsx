import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { LiveIndicator } from './LiveIndicator.tsx'

describe('LiveIndicator', () => {
  it('flux ouvert : « En direct », annoncé comme un statut', () => {
    render(<LiveIndicator connected />)
    expect(screen.getByRole('status')).toHaveTextContent(/^En direct$/)
  })

  it('flux coupé avec un repli : l’âge de la dernière mise à jour', () => {
    render(<LiveIndicator connected={false} secondsAgo={12} />)
    expect(screen.getByRole('status')).toHaveTextContent('En direct · mis à jour il y a 12 s')
  })

  it('repli : l’âge, qui change chaque seconde, n’est pas dans la région annoncée', () => {
    render(<LiveIndicator connected={false} secondsAgo={12} />)
    expect(screen.getByText(/mis à jour il y a 12 s/)).toHaveAttribute('aria-hidden', 'true')
  })

  it('flux coupé sans repli : le texte le dit, sans se limiter à une couleur', () => {
    render(<LiveIndicator connected={false} />)
    expect(screen.getByRole('status')).toHaveTextContent('Temps réel interrompu')
  })

  it('échec de synchronisation : message d’erreur, prioritaire', () => {
    render(<LiveIndicator connected failed />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Synchronisation interrompue · nouvel essai automatique',
    )
  })
})
