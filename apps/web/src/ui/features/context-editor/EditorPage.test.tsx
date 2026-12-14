import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { DraftRejectedError } from '@mnemo/domain/shared/errors.ts'

import { createTestServices, renderApp } from '../../../test/renderApp.tsx'
import { stateFromDetail } from './editorForm.ts'

const EDIT = '/contexts/ctx-nuxt-conventions/edit'

function contentValue(): string {
  const textarea = screen.getByRole('textbox', { name: 'Contenu Markdown du contexte' })
  return textarea instanceof HTMLTextAreaElement ? textarea.value : ''
}

function titleValue(): string {
  const input = screen.getByRole('textbox', { name: 'Titre' })
  return input instanceof HTMLInputElement ? input.value : ''
}

async function findPublish(name: string | RegExp = /^Publier/) {
  return screen.findByRole('button', { name })
}

describe('Édition — scan et blocage de publication (maquette 12)', () => {
  it('bloque la publication tant qu’un secret est détecté, raison exposée', async () => {
    renderApp(EDIT)
    const publish = await findPublish('Publier la v5')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('1 secret potentiel détecté : publication bloquée')
    expect(alert).toHaveTextContent('Ligne 15 · clé d’API (motif sk_live_).')
    expect(publish).toHaveAttribute('aria-disabled', 'true')
    expect(publish).toHaveAccessibleDescription(/Publication impossible : secret potentiel détecté/)
    expect(
      screen.getByRole('textbox', { name: 'Contenu Markdown du contexte' }),
    ).toHaveAccessibleDescription(/publication bloquée/)
  })

  it('« Remplacer par ${NUXT_API_KEY} » corrige le contenu et débloque la publication', async () => {
    const view = renderApp(EDIT)
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remplacer par ${NUXT_API_KEY}' }),
    )
    expect(contentValue()).toContain('NUXT_API_KEY=${NUXT_API_KEY}')
    expect(await screen.findByText('Aucun secret détecté')).toBeInTheDocument()

    const publish = screen.getByRole('button', { name: 'Publier la v5' })
    expect(publish).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(publish)
    await waitFor(() => {
      expect(view.location().pathname).toBe('/contexts/ctx-nuxt-conventions')
    })
    // Le Détail (route lazy) affiche le scan de la version publiée : la v5 nettoyée.
    expect(await screen.findByText('Aucun secret détecté (scan v5)')).toBeInTheDocument()
  })

  it('affiche les findings d’un refus du serveur (422) même absents du scan local', async () => {
    const services = createTestServices()
    vi.spyOn(services.contexts, 'publish').mockRejectedValue(
      new DraftRejectedError(
        ['secret-detected'],
        [{ kind: 'secret', line: 3, pattern: 'ghp_', label: 'jeton GitHub' }],
      ),
    )
    renderApp(EDIT, { services })
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remplacer par ${NUXT_API_KEY}' }),
    )
    expect(await screen.findByText('Aucun secret détecté')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Publier la v5' }))

    expect(await screen.findByText(/Ligne 3 · jeton GitHub \(motif ghp_\)/)).toBeInTheDocument()
    expect(await screen.findByText(/Enregistrement refusé : /)).toBeInTheDocument()
  })

  it('« Faux positif… » exige une justification puis ignore le signalement', async () => {
    renderApp(EDIT)
    await userEvent.click(await screen.findByRole('button', { name: 'Faux positif ligne 15…' }))
    const dialog = screen.getByRole('dialog', { name: 'Faux positif ligne 15' })
    const confirm = within(dialog).getByRole('button', { name: 'Ignorer ce signalement' })
    expect(confirm).toBeDisabled()
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Justification (requise)' }),
      'clé factice',
    )
    await userEvent.click(confirm)

    expect(await screen.findByText(/1 faux positif déclaré/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publier la v5' })).toHaveAttribute(
      'aria-disabled',
      'false',
    )
  })

  it('suggère des tags avec compteurs (combobox)', async () => {
    renderApp(EDIT)
    await userEvent.click(
      await screen.findByRole('button', { name: 'Retirer le tag data-fetching' }),
    )
    await userEvent.type(screen.getByRole('combobox', { name: 'Tags' }), 'data')
    const listbox = await screen.findByRole('listbox', { name: 'Suggestions de tags' })
    expect(
      within(listbox)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'data-fetching6 contextes',
      'database2 contextes',
      'data-viz1 contexte',
      'Créer le tag « data »',
    ])
  })

  it('identifiant figé depuis la v1', async () => {
    renderApp(EDIT)
    const slug = await screen.findByRole('textbox', { name: 'Identifiant (URI MCP)' })
    expect(slug).toHaveAttribute('readonly')
    expect(slug).toHaveAccessibleDescription(
      'Figé depuis la v1 : le changer casserait les mentions existantes.',
    )
  })
})

describe('« Publier » bloqué (SPEC-UX §4.1)', () => {
  it('au clic : dit ce qui manque et amène le focus au champ', async () => {
    const user = userEvent.setup()
    renderApp('/contexts/new')
    const publish = await findPublish('Publier')
    expect(publish).toHaveAttribute('aria-disabled', 'true')
    await user.type(screen.getByRole('textbox', { name: 'Titre' }), 'Hydratation Pinia')
    await user.click(publish)
    const hint = await screen.findByRole('alert', { name: /Pas encore publiable/ })
    expect(hint).toHaveTextContent(/note de version requise/)
    expect(screen.getByRole('textbox', { name: /^Note de version/ })).toHaveFocus()

    await user.type(screen.getByRole('textbox', { name: /^Note de version/ }), 'Première version')
    await waitFor(() => {
      expect(screen.queryByRole('alert', { name: /Pas encore publiable/ })).not.toBeInTheDocument()
    })
  })
})

describe('Création (maquette 14)', () => {
  it('génère l’identifiant, fait apparaître le repo en portée Projet, puis enregistre', async () => {
    const view = renderApp('/contexts/new')
    expect(await screen.findByText('Pas encore enregistré')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publier' })).toHaveAccessibleDescription(
      /titre requis/,
    )

    await userEvent.type(screen.getByRole('textbox', { name: 'Titre' }), 'Hydratation Pinia')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Collection' }), 'Vue')
    expect(screen.getByRole('textbox', { name: 'Identifiant (URI MCP)' })).toHaveValue(
      'vue/hydratation-pinia',
    )

    await userEvent.click(screen.getByRole('radio', { name: 'Projet' }))
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Repo du projet' }),
      'allovoisins/front',
    )
    expect(screen.getByText('Servi aux sessions ouvertes dans ce repo.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Gras' }))
    expect(screen.getByRole('textbox', { name: 'Contenu Markdown du contexte' })).toHaveValue(
      '**texte**',
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }))
    await waitFor(() => {
      expect(view.location().pathname).toBe('/contexts/ctx-vue-hydratation-pinia/edit')
    })
    expect(await screen.findByText(/Brouillon enregistré/)).toBeInTheDocument()
  })

  it('préremplit le titre depuis « Créer « … » » de la Bibliothèque', async () => {
    renderApp('/contexts/new?title=pinia+ssr')
    expect(await screen.findByRole('textbox', { name: 'Titre' })).toHaveValue('pinia ssr')
  })
})

describe('Conflit de version (maquette 15)', () => {
  it('refuse l’enregistrement, montre les différences et permet de repartir de la v5', async () => {
    renderApp(EDIT, { mode: 'conflict' })
    await userEvent.click(await screen.findByRole('button', { name: 'Enregistrer le brouillon' }))
    const alert = await screen.findByRole('alert', {
      name: 'Enregistrement refusé : conflit de version',
    })
    expect(alert).toHaveTextContent('Enregistrement refusé : conflit de version')
    expect(alert).toHaveTextContent('Camille a publié la v5 il y a 2 min pendant votre édition.')
    expect(screen.getByText('Non enregistré')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publier la v5' })).toHaveAccessibleDescription(
      'Résolvez d’abord le conflit de version.',
    )

    await userEvent.click(within(alert).getByRole('button', { name: 'Voir les différences' }))
    const diff = screen.getByRole('dialog', { name: 'Différences avec la v5 publiée' })
    expect(within(diff).getByText(/^− - Les middlewares nommés/)).toBeInTheDocument()
    await userEvent.click(within(diff).getByRole('button', { name: 'Retour à l’édition' }))

    await userEvent.click(within(alert).getByRole('button', { name: 'Repartir de la v5' }))
    expect(contentValue()).toContain('Les middlewares nommés')
    expect(screen.getByRole('button', { name: 'Revenir à mon contenu' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }))
    expect(await screen.findByText(/Brouillon enregistré/)).toBeInTheDocument()
    expect(screen.queryByText('Enregistrement refusé : conflit de version')).not.toBeInTheDocument()
  })
})

describe('Garde de navigation et copie locale', () => {
  it('demande confirmation avant de quitter avec des modifications non enregistrées', async () => {
    const view = renderApp(EDIT)
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    await userEvent.type(title, ' (v2)')
    await userEvent.click(screen.getByRole('link', { name: 'Annuler' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Quitter sans enregistrer ?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }))
    expect(view.location().pathname).toBe(EDIT)

    await userEvent.click(screen.getByRole('link', { name: 'Annuler' }))
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Quitter' }),
    )
    await waitFor(() => {
      expect(view.location().pathname).toBe('/contexts/ctx-nuxt-conventions')
    })
  })

  it('propose de restaurer une copie locale plus récente', async () => {
    localStorage.setItem(
      'mnemo:draft:ctx-nuxt-conventions',
      JSON.stringify({
        draft: {
          title: 'Titre local',
          slug: 'nuxt/conventions-nuxt-4',
          description: '',
          collectionId: 'nuxt',
          tags: ['nuxt'],
          scope: { kind: 'team', team: 'allovoisins' },
          content: '# Local',
          versionNote: '',
        },
        falsePositives: [],
        baseVersion: 4,
        savedAt: '2026-11-23T11:00:00+01:00',
      }),
    )
    renderApp(EDIT)
    expect(
      await screen.findByText(/Une copie locale non enregistrée de ce brouillon existe/),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Restaurer' }))
    expect(screen.getByRole('textbox', { name: 'Titre' })).toHaveValue('Titre local')
    expect(screen.getByText('Non enregistré')).toBeInTheDocument()
  })
})

describe('Modification distante pendant l’édition (temps réel)', () => {
  const ID = 'ctx-nuxt-conventions'
  const BANNER = 'Ce contexte a été modifié ailleurs'
  /** Le serveur associe les tables `tags` et `collections` aux domaines taxonomy et contexts. */
  const TAG_RENAMED = { kind: 'changed', domains: ['taxonomy', 'contexts'] } as const

  /** Laisse TanStack Query publier le résultat de la relecture (notifications différées). */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  function banner() {
    return screen.findByRole('status', { name: BANNER })
  }

  it('un tag renommé ailleurs affiche le bandeau sans toucher à la saisie en cours', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    const typed = `${titleValue()} (local)`
    await userEvent.type(title, ' (local)')

    await services.taxonomy.renameTag('data-fetching', 'recuperation-donnees')
    services.live.emit(TAG_RENAMED)

    const alert = await banner()
    expect(within(alert).getByRole('button', { name: 'Recharger' })).toBeInTheDocument()
    expect(within(alert).getByRole('button', { name: 'Comparer' })).toBeInTheDocument()
    expect(titleValue()).toBe(typed)
    expect(screen.getByRole('button', { name: 'Retirer le tag data-fetching' })).toBeInTheDocument()
  })

  it('« Recharger » demande confirmation, repart du serveur et efface la copie locale', async () => {
    const services = createTestServices()
    const initial = stateFromDetail(await services.contexts.get(ID))
    services.drafts.save(ID, {
      draft: { ...initial.values, title: 'Titre local' },
      falsePositives: [],
      baseVersion: initial.baseVersion,
      savedAt: '2026-11-23T11:00:00+01:00',
    })
    renderApp(EDIT, { services })
    await userEvent.click(await screen.findByRole('button', { name: 'Restaurer' }))
    expect(screen.getByRole('textbox', { name: 'Titre' })).toHaveValue('Titre local')

    await services.taxonomy.renameTag('data-fetching', 'recuperation-donnees')
    services.live.emit(TAG_RENAMED)
    await userEvent.click(within(await banner()).getByRole('button', { name: 'Recharger' }))

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Recharger la version du serveur ?',
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Recharger' }))

    expect(
      await screen.findByRole('button', { name: 'Retirer le tag recuperation-donnees' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Titre' })).toHaveValue(initial.values.title)
    expect(services.drafts.load(ID)).toBeNull()
    expect(screen.queryByRole('status', { name: BANNER })).not.toBeInTheDocument()
    expect(screen.queryByText(/Une copie locale non enregistrée/)).not.toBeInTheDocument()
  })

  it('« Comparer » montre le contenu distant face au contenu local', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    const textarea = await screen.findByRole('textbox', { name: 'Contenu Markdown du contexte' })
    await userEvent.clear(textarea)
    await userEvent.type(textarea, 'Contenu local')

    const detail = await services.contexts.get(ID)
    const initial = stateFromDetail(detail)
    await services.contexts.saveDraft({
      id: detail.context.id,
      baseVersion: initial.baseVersion,
      draft: { ...initial.values, content: 'Contenu distant' },
      falsePositives: [],
    })
    services.live.emit({ kind: 'changed', domains: ['contexts'] })
    await userEvent.click(within(await banner()).getByRole('button', { name: 'Comparer' }))

    const diff = screen.getByRole('dialog', { name: 'Différences avec la version du serveur' })
    expect(within(diff).getByText(/^− Contenu distant/)).toBeInTheDocument()
    expect(within(diff).getByText(/^\+ Contenu local/)).toBeInTheDocument()
    expect(contentValue()).toBe('Contenu local')
  })

  it('pas de bandeau après son propre enregistrement', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    const typed = `${titleValue()} (v2)`
    await userEvent.type(title, ' (v2)')
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }))
    expect(await screen.findByText(/Brouillon enregistré/)).toBeInTheDocument()

    const get = vi.spyOn(services.contexts, 'get')
    services.live.emit({ kind: 'changed', domains: ['contexts'] })
    await waitFor(() => {
      expect(get).toHaveBeenCalled()
    })
    await get.mock.results[0]?.value
    await settle()
    expect(titleValue()).toBe(typed)
    expect(screen.queryByRole('status', { name: BANNER })).not.toBeInTheDocument()
  })

  it('sans saisie en cours, une modification distante est adoptée sans bandeau', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    await screen.findByRole('textbox', { name: 'Contenu Markdown du contexte' })

    const detail = await services.contexts.get(ID)
    const initial = stateFromDetail(detail)
    await services.contexts.saveDraft({
      id: detail.context.id,
      baseVersion: initial.baseVersion,
      draft: { ...initial.values, content: 'Contenu distant' },
      falsePositives: [],
    })
    services.live.emit({ kind: 'changed', domains: ['contexts'] })

    await waitFor(() => {
      expect(contentValue()).toBe('Contenu distant')
    })
    await settle()
    expect(screen.queryByRole('status', { name: BANNER })).not.toBeInTheDocument()
  })

  it('avec une saisie en cours, la même modification distante affiche le bandeau', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    await userEvent.type(title, ' (local)')

    const detail = await services.contexts.get(ID)
    const initial = stateFromDetail(detail)
    await services.contexts.saveDraft({
      id: detail.context.id,
      baseVersion: initial.baseVersion,
      draft: { ...initial.values, content: 'Contenu distant' },
      falsePositives: [],
    })
    services.live.emit({ kind: 'changed', domains: ['contexts'] })

    expect(await banner()).toBeInTheDocument()
    expect(contentValue()).not.toBe('Contenu distant')
  })

  it('« Repartir de la vN » après un conflit retire le bandeau de modification distante', async () => {
    const services = createTestServices('conflict')
    renderApp(EDIT, { services })
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    await userEvent.type(title, ' (local)')
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' }))
    const alert = await screen.findByRole('alert', {
      name: 'Enregistrement refusé : conflit de version',
    })
    // La publication concurrente déclenche un événement : le détail relu diffère de l'éditeur.
    services.live.emit({ kind: 'changed', domains: ['contexts'] })
    expect(await banner()).toBeInTheDocument()

    await userEvent.click(within(alert).getByRole('button', { name: 'Repartir de la v5' }))
    await settle()
    expect(screen.queryByRole('status', { name: BANNER })).not.toBeInTheDocument()
    expect(contentValue()).toContain('Les middlewares nommés')
  })

  it('une relecture en échec après chargement laisse l’éditeur affiché', async () => {
    const services = createTestServices()
    renderApp(EDIT, { services })
    const title = await screen.findByRole('textbox', { name: 'Titre' })
    const typed = `${titleValue()} (local)`
    await userEvent.type(title, ' (local)')

    const get = vi.spyOn(services.contexts, 'get').mockRejectedValue(new Error('réseau'))
    services.live.emit({ kind: 'changed', domains: ['contexts'] })
    await waitFor(() => {
      expect(get).toHaveBeenCalled()
    })
    await expect(get.mock.results[0]?.value).rejects.toThrow('réseau')
    await settle()

    expect(screen.queryByText('Impossible de charger le contexte')).not.toBeInTheDocument()
    expect(titleValue()).toBe(typed)
  })
})
