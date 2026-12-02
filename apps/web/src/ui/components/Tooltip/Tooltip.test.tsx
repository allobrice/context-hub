import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { Tooltip } from './Tooltip.tsx'

describe('Tooltip', () => {
  it('décrit un bouton indisponible au focus et se masque sur Échap', async () => {
    render(
      <Tooltip content="Disponible dans une prochaine version">
        {(trigger) => (
          <button type="button" aria-disabled="true" {...trigger}>
            Comparer…
          </button>
        )}
      </Tooltip>,
    )
    const button = screen.getByRole('button', { name: 'Comparer…' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    await userEvent.tab()
    expect(button).toHaveFocus()
    expect(screen.getByRole('tooltip')).toHaveTextContent('Disponible dans une prochaine version')
    expect(button).toHaveAccessibleDescription('Disponible dans une prochaine version')

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('sans contenu : ni info-bulle ni description, le déclencheur reste le même nœud', () => {
    const trigger = (content: string | null) => (
      <Tooltip content={content}>
        {(props) => (
          <button type="button" {...props}>
            Rejeter…
          </button>
        )}
      </Tooltip>
    )
    const { rerender } = render(trigger('Vérification…'))
    const button = screen.getByRole('button', { name: 'Rejeter…' })
    rerender(trigger(null))
    expect(screen.getByRole('button', { name: 'Rejeter…' })).toBe(button)
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument()
  })
})
