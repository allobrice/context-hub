import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { renderApp } from '../../../test/renderApp.tsx'
import { commandUsage, PLUGIN_COMMANDS } from './pluginCommands.ts'

const follows = (first: Element, second: Element) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

describe('page Claude Code', () => {
  it('présente le plugin avant la configuration manuelle, le jeton dans l’installation', async () => {
    renderApp('/mcp')
    const why = await screen.findByRole('region', { name: 'Pourquoi le plugin mnemo' })
    const install = screen.getByRole('region', { name: 'Installer' })
    const commands = screen.getByRole('region', { name: 'Commandes' })
    const manual = screen.getByRole('region', { name: 'Sans le plugin' })
    expect(follows(why, install) && follows(install, commands) && follows(commands, manual)).toBe(
      true,
    )
    expect(
      await within(install).findByRole('textbox', { name: /^Nom du jeton/ }),
    ).toBeInTheDocument()
  })

  it('donne les commandes d’installation à copier', async () => {
    const user = userEvent.setup()
    renderApp('/mcp')
    await user.click(
      await screen.findByRole('button', { name: 'Copier la commande d’installation' }),
    )
    expect(await navigator.clipboard.readText()).toBe('/plugin install mnemo@mnemo')
    expect(screen.getByText('/plugin marketplace add allobrice/context-hub')).toBeInTheDocument()
    expect(screen.getByText('claude mcp remove mnemo')).toBeInTheDocument()
  })

  it('liste les 9 commandes du plugin, avec leur syntaxe', async () => {
    renderApp('/mcp')
    const commands = await screen.findByRole('region', { name: 'Commandes' })
    expect(PLUGIN_COMMANDS).toHaveLength(9)
    expect(
      within(commands)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(expect.arrayContaining(PLUGIN_COMMANDS.map(commandUsage)))
  })

  it('garde la configuration manuelle CLI / .mcp.json, sans jeton en clair', async () => {
    renderApp('/mcp')
    const manual = await screen.findByRole('region', { name: 'Sans le plugin' })
    expect(
      within(manual).getByText(/claude mcp add --transport http --scope user/),
    ).toBeInTheDocument()
    await userEvent.click(within(manual).getByRole('radio', { name: '.mcp.json' }))
    expect(within(manual).getByText(/"mcpServers"/)).toHaveTextContent('Bearer ${MNEMO_TOKEN}')
  })
})
