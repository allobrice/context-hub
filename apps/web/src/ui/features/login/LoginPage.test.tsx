import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { UnauthorizedError } from '../../../application/errors.ts'
import { createTestServices, renderApp } from '../../../test/renderApp.tsx'

describe('Connexion', () => {
  it('sans session, une page protégée redirige vers la connexion en gardant la page demandée', async () => {
    const { location } = renderApp('/missions?filter=ready', { mode: 'signed-out' })
    expect(await screen.findByRole('heading', { name: 'Mnémosyne' })).toBeInTheDocument()
    expect(location().pathname).toBe('/login')
    expect(new URLSearchParams(location().search).get('returnTo')).toBe('/missions?filter=ready')
  })

  it('affiche la marque, décorative, au-dessus du titre', async () => {
    renderApp('/login', { mode: 'signed-out' })
    const title = await screen.findByRole('heading', { name: 'Mnémosyne' })
    const mark = title.previousElementSibling
    expect(mark?.tagName.toLowerCase()).toBe('svg')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark).toHaveAttribute('width', '48')
  })

  it('la connexion de dev ouvre la session et revient à la page demandée', async () => {
    const user = userEvent.setup()
    const { location } = renderApp('/login?returnTo=%2Ftaxonomy', { mode: 'signed-out' })
    await user.click(await screen.findByRole('button', { name: 'Connexion de dev' }))
    await waitFor(() => {
      expect(location().pathname).toBe('/taxonomy')
    })
  })

  it('affiche la raison d’un refus renvoyé par le serveur', async () => {
    renderApp('/login?error=not_member', { mode: 'signed-out' })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'n’est pas membre actif de l’organisation',
    )
  })

  it('une raison inconnue donne un message générique (paramètre libre)', async () => {
    renderApp('/login?error=%3Cscript%3E', { mode: 'signed-out' })
    expect(await screen.findByRole('alert')).toHaveTextContent('La connexion a échoué')
  })

  it('ne renvoie jamais vers une autre origine après connexion', async () => {
    const user = userEvent.setup()
    const { location } = renderApp('/login?returnTo=%2F%2Fevil.example', { mode: 'signed-out' })
    await user.click(await screen.findByRole('button', { name: 'Connexion de dev' }))
    await waitFor(() => {
      expect(location().pathname).toBe('/')
    })
  })

  it('déjà connecté, l’écran de connexion renvoie à la page demandée', async () => {
    const { location } = renderApp('/login?returnTo=%2Fmcp')
    await waitFor(() => {
      expect(location().pathname).toBe('/mcp')
    })
  })

  it('la déconnexion ramène à l’écran de connexion', async () => {
    const user = userEvent.setup()
    const { location } = renderApp('/taxonomy')
    await user.click(await screen.findByRole('button', { name: 'Se déconnecter' }))
    await waitFor(() => {
      expect(location().pathname).toBe('/login')
    })
    expect(await screen.findByRole('button', { name: 'Connexion de dev' })).toBeInTheDocument()
  })

  it('un 401 en cours de route (session expirée) ramène à la connexion', async () => {
    const services = createTestServices()
    const { location } = renderApp('/taxonomy', { services })
    expect(await screen.findByRole('button', { name: 'Se déconnecter' })).toBeInTheDocument()

    // La session expire côté serveur : les requêtes suivantes répondent 401.
    await services.session.logout()
    services.overview.getOverview = () => Promise.reject(new UnauthorizedError())
    act(() => {
      services.live.emit({ kind: 'resync' })
    })
    await waitFor(() => {
      expect(location().pathname).toBe('/login')
    })
    expect(new URLSearchParams(location().search).get('returnTo')).toBe('/taxonomy')
  })
})
