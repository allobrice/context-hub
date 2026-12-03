import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { createTestServices } from '../../../test/renderApp.tsx'
import { AppProviders } from '../providers/AppProviders.tsx'
import { createQueryClient } from '../providers/createQueryClient.ts'
import { LiveStatusIndicator } from './LiveStatusIndicator.tsx'

describe('LiveStatusIndicator', () => {
  it('rien avant la première connexion, puis « En direct », puis l’interruption', () => {
    const services = createTestServices()
    services.live.setConnected(false)
    render(
      <AppProviders services={services} queryClient={createQueryClient()}>
        <LiveStatusIndicator />
      </AppProviders>,
    )
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    act(() => {
      services.live.setConnected(true)
    })
    expect(screen.getByRole('status')).toHaveTextContent('En direct')

    act(() => {
      services.live.setConnected(false)
    })
    expect(screen.getByRole('status')).toHaveTextContent('Temps réel interrompu')
  })
})
