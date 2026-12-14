import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { createTestServices, renderApp } from '../../../test/renderApp.tsx'

function section(name: string) {
  return screen.getByRole('region', { name: new RegExp(`^${name}`) })
}

describe('À traiter (SPEC-UX §1, maquette 01)', () => {
  it('trois sections : missions à valider, questions, brouillons, puis la colonne', async () => {
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'À traiter' })).toBeInTheDocument()

    const missions = await screen.findByRole('list', {
      name: 'Missions à valider, les plus prioritaires',
    })
    expect(within(missions).getAllByRole('listitem')).toHaveLength(4)
    const toValidate = section('Missions à valider')
    expect(within(toValidate).getByText('expirent dans 2 j')).toBeInTheDocument()
    expect(
      within(toValidate).getByRole('button', { name: /^Valider le lot \(10\)…$/ }),
    ).toBeVisible()
    expect(
      within(toValidate).getByRole('link', { name: 'Voir les 7 autres dans Missions' }),
    ).toHaveAttribute('href', '/missions?filter=to_validate')

    const questions = await screen.findByRole('list', { name: 'Questions des sessions' })
    const question = within(questions)
      .getAllByRole('listitem')
      .find((item) => within(item).queryByText('#25', { exact: false }) !== null)
    if (question === undefined) throw new Error('question #25 absente')
    expect(within(question).getByText('sans réponse depuis 6 j')).toBeInTheDocument()
    expect(
      within(question).getByRole('link', { name: /^Répondre point par point à la question #25/ }),
    ).toHaveAttribute('href', '/workspaces/avis-clients#question-25')

    const drafts = await screen.findByRole('list', { name: 'Brouillons à publier' })
    expect(within(drafts).getAllByRole('listitem').length).toBeGreaterThan(0)

    const aside = screen.getByRole('complementary', {
      name: 'État des sessions et de la connexion',
    })
    expect(within(aside).getByRole('link', { name: 'Gérer les jetons' })).toHaveAttribute(
      'href',
      '/mcp',
    )
    expect(await within(aside).findByText('Serveur MCP en ligne')).toBeInTheDocument()
  })

  it('« Valider le lot (N)… » demande une confirmation, puis valide tout le lot', async () => {
    const user = userEvent.setup()
    renderApp('/')
    await user.click(await screen.findByRole('button', { name: 'Valider le lot (10)…' }))
    const dialog = await screen.findByRole('dialog', { name: /^Valider le lot/ })
    await user.click(within(dialog).getByRole('button', { name: 'Valider 10 missions' }))

    expect(await screen.findByText('10 validées')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    // Il reste la mission hors lot : la section reste, sans bouton de lot.
    const list = await screen.findByRole('list', {
      name: 'Missions à valider, les plus prioritaires',
    })
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    })
    expect(screen.queryByRole('button', { name: /^Valider le lot/ })).not.toBeInTheDocument()
    // Le bouton du lot a disparu : le focus va au titre de la section, pas sur <body>.
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^Missions à valider/ })).toHaveFocus()
    })
  })

  it('valide une mission seule ; le focus revient au titre de la section', async () => {
    const user = userEvent.setup()
    renderApp('/')
    const list = await screen.findByRole('list', {
      name: 'Missions à valider, les plus prioritaires',
    })
    const [first] = within(list).getAllByRole('listitem')
    if (first === undefined) throw new Error('aucune mission')
    await user.click(within(first).getByRole('button', { name: /^Valider : / }))
    expect(await screen.findByText('1 validée')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^Missions à valider/ })).toHaveFocus()
    })
    expect(await screen.findByText(/^Mission validée : .+\.$/)).toBeInTheDocument()
  })

  it('la dernière validation vide l’accueil : le focus va au titre de la page', async () => {
    const user = userEvent.setup()
    const services = createTestServices()
    // Ni question ni brouillon : valider les missions vide l'accueil.
    services.workspaces.openQuestions = () => Promise.resolve({ items: [], total: 0 })
    services.contexts.myDrafts = () => Promise.resolve([])
    renderApp('/', { services })

    await user.click(await screen.findByRole('button', { name: 'Valider le lot (10)…' }))
    const dialog = await screen.findByRole('dialog', { name: /^Valider le lot/ })
    await user.click(within(dialog).getByRole('button', { name: 'Valider 10 missions' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    const list = await screen.findByRole('list', {
      name: 'Missions à valider, les plus prioritaires',
    })
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    })
    await user.click(within(list).getByRole('button', { name: /^Valider : / }))

    expect(
      await screen.findByRole('heading', { name: 'Rien à traiter. Les sessions avancent seules.' }),
    ).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'À traiter' })).toHaveFocus()
    })
  })

  it('vide : « Rien à traiter » et un lien vers Missions (?mock=inbox-empty)', async () => {
    renderApp('/', { mode: 'inbox-empty' })
    expect(
      await screen.findByRole('heading', { name: 'Rien à traiter. Les sessions avancent seules.' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Voir les missions' })).toHaveAttribute(
      'href',
      '/missions',
    )
    expect(screen.queryByRole('region', { name: /^Missions à valider/ })).not.toBeInTheDocument()
  })

  it('une section en erreur n’empêche pas les autres (?mock=inbox-error-questions)', async () => {
    renderApp('/', { mode: 'inbox-error-questions' })
    expect(
      await screen.findByText('Impossible de charger « Questions des sessions »'),
    ).toBeInTheDocument()
    expect(
      within(section('Questions des sessions')).getByRole('button', { name: 'Réessayer' }),
    ).toBeVisible()
    expect(
      await screen.findByRole('list', { name: 'Missions à valider, les plus prioritaires' }),
    ).toBeInTheDocument()
    expect(await screen.findByRole('list', { name: 'Brouillons à publier' })).toBeInTheDocument()
  })

  it('sidebar : « À traiter » en tête avec son compteur ; Ctrl K ouvre la Bibliothèque, recherche focalisée', async () => {
    const user = userEvent.setup()
    const view = renderApp('/', { services: createTestServices() })
    const nav = await screen.findByRole('link', { name: /^À traiter/ })
    expect(nav).toHaveAttribute('aria-current', 'page')
    await waitFor(() => {
      expect(nav).toHaveTextContent(/À traiter\s*\d+/)
    })

    await user.keyboard('{Control>}k{/Control}')
    await waitFor(() => {
      expect(view.location().pathname).toBe('/library')
    })
    expect(await screen.findByRole('searchbox')).toHaveFocus()
  })
})
