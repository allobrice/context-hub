import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { renderApp } from '../../../test/renderApp.tsx'

describe('Connexion MCP : mes jetons d’agent', () => {
  it('liste les jetons avec leur statut', async () => {
    renderApp('/mcp')
    const list = await screen.findByRole('list', { name: 'Jetons' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Portable')
    expect(items[0]).toHaveTextContent('Actif')
    expect(items[1]).toHaveTextContent('Ancien poste')
    expect(items[1]).toHaveTextContent('Révoqué')
    // Un jeton révoqué ne se révoque plus.
    expect(within(items[1] ?? list).queryByRole('button', { name: 'Révoquer' })).toBeNull()
  })

  it('crée un jeton : affiché une seule fois, puis masqué', async () => {
    const user = userEvent.setup()
    renderApp('/mcp')
    await user.type(await screen.findByLabelText('Nom du jeton'), 'Poste fixe')
    await user.selectOptions(screen.getByLabelText('Validité'), 'never')
    await user.click(screen.getByRole('button', { name: 'Créer un jeton' }))

    const issued = await screen.findByRole('status', { name: 'Jeton créé' })
    expect(issued).toHaveTextContent('Jeton « Poste fixe » créé')
    expect(within(issued).getByText(/^mnemo_demo-/)).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Jetons' })
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('sans expiration')
    })

    await user.click(screen.getByRole('button', { name: 'J’ai copié le jeton' }))
    expect(screen.queryByText(/^mnemo_demo-/)).toBeNull()
    expect(screen.getByLabelText('Nom du jeton')).toBeInTheDocument()
  })

  it('révoque un jeton après confirmation', async () => {
    const user = userEvent.setup()
    renderApp('/mcp')
    const list = await screen.findByRole('list', { name: 'Jetons' })
    await user.click(within(list).getByRole('button', { name: 'Révoquer' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Révoquer « Portable » ?' })
    await user.click(within(dialog).getByRole('button', { name: 'Révoquer' }))
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Révoqué')
    })
    expect(within(list).queryByRole('button', { name: 'Révoquer' })).toBeNull()
  })
})
