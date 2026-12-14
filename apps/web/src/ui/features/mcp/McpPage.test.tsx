import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { renderApp } from '../../../test/renderApp.tsx'

describe('Connexion MCP', () => {
  it('les 3 étapes de mise en route passent avant le formulaire (SPEC-UX §4.2)', async () => {
    renderApp('/mcp')
    const steps = await screen.findByRole('region', { name: 'Mise en route' })
    const form = await screen.findByRole('textbox', { name: /^Nom du jeton/ })
    expect(steps.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('bascule la configuration CLI / .mcp.json, sans jeton en clair', async () => {
    renderApp('/mcp')
    expect(
      await screen.findByText(/claude mcp add --transport http --scope user/),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: '.mcp.json' }))
    expect(screen.getByText(/"mcpServers"/)).toHaveTextContent('Bearer ${MNEMO_TOKEN}')
  })
})
