import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { LCP_PROMPT } from '@mnemo/domain/fixtures/missions.ts'
import { MissionTransitionError } from '@mnemo/domain/missions/errors.ts'

import { RepositoryUnavailableError } from '../../../../application/errors.ts'
import { finishAsSession } from '../../../../test/missionSession.ts'
import { createTestServices, renderApp } from '../../../../test/renderApp.tsx'

async function rows() {
  const table = await screen.findByRole('table', { name: 'Missions' })
  return within(table).getAllByRole('row').slice(1)
}

function radio(name: RegExp) {
  return screen.getByRole('radio', { name })
}

// Maquette 31 : 4 missions à traiter. Les fixtures y ajoutent le lot « Migration auth » (3 missions
// ouvertes) et le lot « Perf déconnecté » (10 à valider, refonte UX) : la file compte 17 missions ;
// filtrée sur le lot de l'audit, elle retrouve la maquette.
describe('Missions : file (maquette 31 et lot Migration auth)', () => {
  it('liste les missions à traiter par priorité, puis ancienneté', async () => {
    renderApp('/missions')
    const all = await rows()
    expect(all).toHaveLength(17)
    // Le lot « Perf déconnecté », le plus ancien, ouvre chaque priorité (4 P1, puis 6 P2).
    expect(all[0]).toHaveTextContent('Mesurer la ligne de base perf de /v/, /r/')
    expect(all[0]).toHaveTextContent('À valider')
    expect(all[9]).toHaveTextContent('P2')
    const [lcp, fonts, endpoint, web, ios] = all.slice(4, 9)
    const [vendor, footer] = all.slice(15)

    expect(lcp).toHaveTextContent('P1')
    expect(lcp).toHaveTextContent('Lazy-load du carrousel de la home')
    expect(lcp).toHaveTextContent('LCP mobile 3,8 s : l’image du carrousel est l’élément LCP')
    expect(lcp).toHaveTextContent('perflcp')
    expect(lcp).toHaveTextContent('À jour (a41c9e2)')
    expect(lcp).toHaveTextContent('Prête')
    expect(lcp).toHaveTextContent('en attente d’une session')
    expect(lcp).toHaveTextContent('expire dans 13 j')

    expect(fonts).toHaveTextContent('Précharger TT Chocolates et passer en font-display: swap')
    expect(fonts).toHaveTextContent('En cours')
    expect(fonts).toHaveTextContent('web-2 · réservée 18 min')

    // Lot « Migration auth » (prérequis) : P1, créé après l'audit.
    expect(endpoint).toHaveTextContent('Implémenter POST /auth/session')
    expect(endpoint).toHaveTextContent('En cours')
    expect(web).toHaveTextContent('Brancher le front sur la session Nitro')
    expect(web).toHaveTextContent('Prête')
    expect(web).toHaveTextContent('en attente d’une session')
    // Prérequis non terminé : « En attente », et ce qui est attendu.
    expect(ios).toHaveTextContent('Passer l’app iOS au cookie de session')
    expect(ios).toHaveTextContent('En attente')
    expect(ios).not.toHaveTextContent('Prête')
    expect(ios).toHaveTextContent('attend : auth-endpoint-session (en cours)')

    expect(vendor).toHaveTextContent('P2')
    expect(vendor).toHaveTextContent('Découper le chunk vendor (lodash, dayjs)')
    expect(vendor).toHaveTextContent('2 fichiers modifiés')
    expect(vendor).toHaveTextContent('à revérifier avant de prendre')

    expect(footer).toHaveTextContent('Hydratation différée du footer')
    expect(footer).toHaveTextContent('À valider')
    expect(footer).toHaveTextContent('portée équipe : validation requise')

    expect(screen.getByText('Tri : priorité, puis ancienneté')).toBeInTheDocument()
    expect(screen.getByText('/mnemo:next')).toBeInTheDocument()
  })

  it('affiche les compteurs de chaque filtre', async () => {
    renderApp('/missions')
    await rows()
    const counts = {
      'À traiter': '17',
      'À valider': '11',
      Prêtes: '4',
      'En cours': '2',
      Archivées: '3',
      Toutes: '20',
    }
    for (const [label, count] of Object.entries(counts)) {
      const option = radio(new RegExp(`^${label}`))
      expect(within(option).getByText(count)).toBeInTheDocument()
    }
    expect(radio(/^À traiter/)).toHaveAttribute('aria-checked', 'true')
  })

  it('changement de filtre : file précédente gardée (atténuée, aria-busy) jusqu’à la réponse', async () => {
    const services = createTestServices()
    const list = services.missions.list.bind(services.missions)
    const answer = vi.spyOn(services.missions, 'list')
    renderApp('/missions', { services })
    expect(await rows()).toHaveLength(17)

    let release: () => void = () => undefined
    answer.mockImplementationOnce(async (query) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return list(query)
    })
    await userEvent.click(radio(/^Archivées/))

    const table = screen.getByRole('table', { name: 'Missions' })
    const body = within(table).getAllByRole('rowgroup').at(-1)
    expect(body).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByLabelText('Chargement des missions')).not.toBeInTheDocument()
    expect(await rows()).toHaveLength(17)
    expect(within(radio(/^Archivées/)).getByText('3')).toBeInTheDocument()
    expect(within(radio(/^À traiter/)).getByText('17')).toBeInTheDocument()

    release()
    await waitFor(async () => {
      expect(await rows()).toHaveLength(3)
    })
    expect(within(table).getAllByRole('rowgroup').at(-1)).toHaveAttribute('aria-busy', 'false')
  })

  it('lien selon SPEC §1 : ?status=draft ouvre le filtre « À valider »', async () => {
    renderApp('/missions?status=draft')
    expect(await rows()).toHaveLength(11)
    expect(radio(/^À valider/)).toHaveAttribute('aria-checked', 'true')
  })

  it('change de filtre dans l’URL en conservant les paramètres inconnus', async () => {
    const { location } = renderApp('/missions?mock=demo')
    await rows()
    await userEvent.click(radio(/^Archivées/))
    expect(new URLSearchParams(location().search).get('filter')).toBe('archived')
    expect(new URLSearchParams(location().search).get('mock')).toBe('demo')
    const archived = await screen.findByRole('link', {
      name: 'Servir les visuels de la home en AVIF',
    })
    expect(archived.closest('[role="row"]')).toHaveTextContent('Terminée')
    expect(await rows()).toHaveLength(3)

    await userEvent.click(radio(/^À traiter/))
    expect(location().search).toBe('?mock=demo')
  })

  it('filtre par tag : chip retirable, commande et compteurs mis à jour', async () => {
    const { location } = renderApp('/missions')
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Tags' }))
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'lcp' }))
    expect(new URLSearchParams(location().search).get('tags')).toBe('lcp')
    await waitFor(async () => {
      expect(await rows()).toHaveLength(1)
    })
    expect(screen.getByText('/mnemo:next lcp')).toBeInTheDocument()
    expect(within(radio(/^Toutes/)).getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Tags : lcp/ })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Retirer le filtre Tags' }))
    expect(location().search).toBe('')
    await waitFor(async () => {
      expect(await rows()).toHaveLength(17)
    })
  })

  it('menus Tags et Repo : seulement les valeurs des missions de l’onglet affiché', async () => {
    renderApp('/missions?filter=ready')
    expect(await rows()).toHaveLength(4)
    await userEvent.click(screen.getByRole('button', { name: 'Tags' }))
    // `fonts` n'est porté que par une mission en cours, absente du filtre « Prêtes ».
    expect(screen.queryByRole('menuitemcheckbox', { name: 'fonts' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitemcheckbox', { name: 'perf' })).toBeInTheDocument()
  })

  it('filtre par repo', async () => {
    const { location } = renderApp('/missions')
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Repo' }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'allovoisins/front' }))
    expect(new URLSearchParams(location().search).get('repo')).toBe('allovoisins/front')
    expect(await screen.findByRole('button', { name: /Repo : allovoisins\/front/ })).toBeVisible()
    await waitFor(async () => {
      expect(await rows()).toHaveLength(5)
    })
  })

  it('menu Lot : lot créé le plus récemment en tête, sélection unique dans l’URL, autres filtres conservés', async () => {
    const { location } = renderApp('/missions?filter=ready&tags=perf&mock=1')
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    const menu = screen.getByRole('menu', { name: 'Filtrer par lot' })
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual([
      'Tous les lots',
      'Migration auth · sessions Nitro',
      'Audit perf · page d’accueil Nuxt',
    ])
    expect(within(menu).getByRole('menuitemradio', { name: 'Tous les lots' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await userEvent.click(
      within(menu).getByRole('menuitemradio', { name: 'Audit perf · page d’accueil Nuxt' }),
    )
    const params = new URLSearchParams(location().search)
    expect(params.get('batch')).toBe('audit-perf-home-2026-11')
    expect(params.get('filter')).toBe('ready')
    expect(params.get('tags')).toBe('perf')
    expect(params.get('mock')).toBe('1')
    expect(
      await screen.findByRole('button', { name: 'Lot : Audit perf · page d’accueil Nuxt' }),
    ).toHaveAttribute('aria-haspopup', 'menu')
    expect(await screen.findByRole('region', { name: 'Origine des missions' })).toBeVisible()
  })

  it('menu Lot : la croix et « Tous les lots » retirent le filtre, les autres restent', async () => {
    const { location } = renderApp('/missions?batch=auth-sessions-2026-11&repo=allovoisins/api')
    const search = () => new URLSearchParams(location().search)
    await userEvent.click(await screen.findByRole('button', { name: 'Retirer le filtre Lot' }))
    expect(search().get('batch')).toBeNull()
    expect(search().get('repo')).toBe('allovoisins/api')

    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    await userEvent.click(
      screen.getByRole('menuitemradio', { name: 'Migration auth · sessions Nitro' }),
    )
    expect(search().get('batch')).toBe('auth-sessions-2026-11')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Lot : Migration auth · sessions Nitro' }),
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Tous les lots' }))
    expect(search().get('batch')).toBeNull()
    expect(search().get('repo')).toBe('allovoisins/api')
  })

  it('lien vers un lot absent des facettes : chip nommée par l’identifiant, retirable', async () => {
    renderApp('/missions?batch=lot-inconnu')
    expect(await screen.findByRole('button', { name: 'Lot : lot-inconnu' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retirer le filtre Lot' })).toBeInTheDocument()
  })

  it('un repo sans mission : message, filtres toujours disponibles', async () => {
    renderApp('/missions?repo=allovoisins/back')
    expect(await screen.findByText('Aucune mission à traiter pour ces filtres.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retirer le filtre Repo' })).toBeInTheDocument()
  })

  it('la ligne mène au détail', async () => {
    const { location } = renderApp('/missions')
    await userEvent.click(
      await screen.findByRole('link', { name: 'Lazy-load du carrousel de la home' }),
    )
    await waitFor(() => {
      expect(location().pathname).toBe('/missions/perf-lcp-carrousel')
    })
  })
})

describe('Missions : bloc Origine', () => {
  it('absent sans filtre de lot', async () => {
    renderApp('/missions')
    await rows()
    expect(screen.queryByRole('region', { name: 'Origine des missions' })).not.toBeInTheDocument()
  })

  it('file filtrée par lot : libellé, session, repo @ commit, date et avancement', async () => {
    renderApp('/missions?batch=audit-perf-home-2026-11')
    const origin = await screen.findByRole('region', { name: 'Origine des missions' })
    expect(origin).toHaveTextContent('Audit perf · page d’accueil Nuxt')
    expect(origin).toHaveTextContent('Session perf-1 (Brice)')
    expect(origin).toHaveTextContent('allovoisins/front @ a41c9e2')
    expect(origin).toHaveTextContent('22 nov., 14:16')
    expect(
      within(origin).getByRole('img', {
        name: '6 missions : 1 terminée, 1 en cours, 2 prêtes, 1 à valider, 1 abandonnée',
      }),
    ).toBeInTheDocument()
    expect(await rows()).toHaveLength(4)
  })

  it('lot à dépendances : les missions en attente sont comptées à part dans la légende', async () => {
    renderApp('/missions?batch=auth-sessions-2026-11')
    const origin = await screen.findByRole('region', { name: 'Origine des missions' })
    expect(origin).toHaveTextContent('Migration auth · sessions Nitro')
    expect(
      within(origin).getByRole('img', {
        name: '4 missions : 1 terminée, 1 en cours, 1 prête, 1 en attente',
      }),
    ).toBeInTheDocument()
    expect(origin).toHaveTextContent('1 terminée1 en cours1 prête1 en attente')
    expect(await rows()).toHaveLength(3)
  })

  it('lecture des missions en attente en échec : prêtes non séparées, et le bloc le dit', async () => {
    const services = createTestServices()
    const list = services.missions.list.bind(services.missions)
    vi.spyOn(services.missions, 'list').mockImplementation((query) =>
      query.filter === 'ready'
        ? Promise.reject(new RepositoryUnavailableError('HTTP_503', 'indisponible', 'req-1'))
        : list(query),
    )
    renderApp('/missions?batch=auth-sessions-2026-11', { services })
    const origin = await screen.findByRole('region', { name: 'Origine des missions' })
    expect(
      within(origin).getByRole('img', {
        name: '4 missions : 1 terminée, 1 en cours, 2 prêtes. Attente non vérifiée : des missions prêtes attendent peut-être un prérequis.',
      }),
    ).toBeInTheDocument()
    expect(origin).toHaveTextContent(
      'Attente non vérifiée : des missions prêtes attendent peut-être un prérequis.',
    )
  })

  describe('Supprimer le lot', () => {
    const CLOSED_BATCH = 'lot-clos'

    /** Lot de deux missions abandonnées, à côté des lots des fixtures. */
    async function withClosedBatch() {
      const services = createTestServices()
      for (const title of ['Lot clos 1', 'Lot clos 2']) {
        const created = await services.missions.create({
          title,
          summary: 'Mission de test',
          prompt: LCP_PROMPT,
          priority: 'P3',
          tags: [],
          scope: { kind: 'team', team: 'allovoisins' },
          origin: { label: 'Lot clos de test', batchId: CLOSED_BATCH },
          codeRef: { repo: 'allovoisins/front', commit: 'a41c9e2', files: [] },
          linkedContextIds: [],
          dependsOn: [],
          workspace: null,
        })
        await services.missions.drop(created.mission.slug, 'Obsolète')
      }
      return services
    }

    it('désactivé avec une explication tant qu’une mission du lot est vivante', async () => {
      const services = createTestServices()
      const purge = vi.spyOn(services.missions, 'purgeBatch')
      renderApp('/missions?batch=audit-perf-home-2026-11', { services })
      const origin = await screen.findByRole('region', { name: 'Origine des missions' })
      const button = within(origin).getByRole('button', { name: 'Supprimer le lot' })
      expect(button).toHaveAttribute('aria-disabled', 'true')
      await userEvent.click(button)
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      await userEvent.hover(button)
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        '4 missions sont encore à valider, prêtes ou en cours',
      )
      expect(purge).not.toHaveBeenCalled()
    })

    it('actif sur un lot clos : confirmation avec le nombre de missions et l’historique conservé', async () => {
      const services = await withClosedBatch()
      renderApp(`/missions?batch=${CLOSED_BATCH}&filter=all`, { services })
      const origin = await screen.findByRole('region', { name: 'Origine des missions' })
      const button = within(origin).getByRole('button', { name: 'Supprimer le lot' })
      expect(button).not.toHaveAttribute('aria-disabled')
      await userEvent.click(button)
      const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le lot ?' })
      expect(dialog).toHaveTextContent('2 missions seront supprimées')
      expect(dialog).toHaveTextContent(
        'Leur historique est conservé en base (non consultable dans l’UI).',
      )
      await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }))
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      })
      expect(await services.missions.batch(CLOSED_BATCH)).toMatchObject({ total: 2 })
    })

    it('confirmer purge le lot, retire le filtre de lot et le lot du menu', async () => {
      const services = await withClosedBatch()
      const batchRead = vi.spyOn(services.missions, 'batch')
      const { location } = renderApp(`/missions?batch=${CLOSED_BATCH}&filter=archived`, {
        services,
      })
      const origin = await screen.findByRole('region', { name: 'Origine des missions' })
      await userEvent.click(within(origin).getByRole('button', { name: 'Supprimer le lot' }))
      const dialog = await screen.findByRole('alertdialog')
      const readsBeforePurge = batchRead.mock.calls.length
      await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer le lot' }))
      // Les deux dans le même waitFor : RouterProvider rend ses changements d'état dans une
      // transition React, l'URL du routeur peut donc précéder le DOM (machine chargée).
      await waitFor(() => {
        expect(location().search).not.toContain('batch=')
        expect(
          screen.queryByRole('region', { name: 'Origine des missions' }),
        ).not.toBeInTheDocument()
      })
      // Aucune relecture du lot purgé après la purge (le 404 démonterait le bloc trop tôt).
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(batchRead).toHaveBeenCalledTimes(readsBeforePurge)
      await expect(services.missions.batch(CLOSED_BATCH)).rejects.toThrow()
      await userEvent.click(await screen.findByRole('button', { name: /^Lot/ }))
      expect(screen.queryByRole('menuitemcheckbox', { name: /Lot clos de test/ })).toBeNull()
      expect(screen.queryByRole('menuitemradio', { name: /Lot clos de test/ })).toBeNull()
    })

    it('revenir sur ?batch= d’un lot purgé n’affiche plus l’ancien lot ni son bouton', async () => {
      const services = await withClosedBatch()
      const { router } = renderApp(`/missions?batch=${CLOSED_BATCH}&filter=archived`, { services })
      const origin = await screen.findByRole('region', { name: 'Origine des missions' })
      await userEvent.click(within(origin).getByRole('button', { name: 'Supprimer le lot' }))
      const dialog = await screen.findByRole('alertdialog')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer le lot' }))
      await waitFor(() => {
        expect(router.state.location.search).not.toContain('batch=')
        expect(screen.queryByRole('region', { name: 'Origine des missions' })).toBeNull()
      })
      // Le temps d'un retour de l'utilisateur : le cache du lot, sans observateur, est vidé.
      await new Promise((resolve) => setTimeout(resolve, 20))
      await act(async () => {
        await router.navigate(`/missions?batch=${CLOSED_BATCH}&filter=archived`)
      })
      expect(await screen.findByRole('alert')).toHaveTextContent('Lot de missions introuvable')
      expect(screen.queryByRole('region', { name: 'Origine des missions' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Supprimer le lot' })).toBeNull()
    })

    it('un refus du serveur reste affiché dans la confirmation', async () => {
      const services = await withClosedBatch()
      vi.spyOn(services.missions, 'purgeBatch').mockRejectedValue(
        new MissionTransitionError({
          rejection: 'batch-not-closed',
          status: 'ready',
          command: 'purge',
        }),
      )
      renderApp(`/missions?batch=${CLOSED_BATCH}&filter=all`, { services })
      const origin = await screen.findByRole('region', { name: 'Origine des missions' })
      await userEvent.click(within(origin).getByRole('button', { name: 'Supprimer le lot' }))
      const dialog = await screen.findByRole('alertdialog')
      await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer le lot' }))
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Le lot compte encore des missions',
      )
    })
  })

  it('une relecture du lot en erreur (hors 404) garde le panneau déjà affiché', async () => {
    const services = createTestServices()
    const real = services.missions.batch.bind(services.missions)
    let failNext = false
    const batch = vi
      .spyOn(services.missions, 'batch')
      .mockImplementation((id) =>
        failNext
          ? Promise.reject(new RepositoryUnavailableError('HTTP_503', 'indisponible', 'req-1'))
          : real(id),
      )
    renderApp('/missions?batch=auth-sessions-2026-11', { services })
    await screen.findByRole('region', { name: 'Origine des missions' })
    failNext = true
    act(() => {
      services.live.emit({ kind: 'changed', domains: ['missions'] })
    })
    await waitFor(() => {
      expect(batch).toHaveBeenCalledTimes(2)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('region', { name: 'Origine des missions' })).toBeVisible()
    expect(screen.queryByText('Lot de missions introuvable')).toBeNull()
  })

  it('chargement du bloc : annoncé (role status)', async () => {
    const services = createTestServices()
    vi.spyOn(services.missions, 'batch').mockReturnValue(new Promise(() => undefined))
    renderApp('/missions?batch=auth-sessions-2026-11', { services })
    expect(await screen.findByRole('status', { busy: true })).toHaveTextContent(
      'Chargement de l’origine des missions',
    )
  })

  it('maquette 31 : filtrée sur le lot de l’audit, la file retrouve ses 4 missions à traiter', async () => {
    renderApp('/missions?batch=audit-perf-home-2026-11')
    expect(await rows()).toHaveLength(4)
    expect(within(radio(/^À traiter/)).getByText('4')).toBeInTheDocument()
  })
})

describe('Missions : états (maquettes 32, chargement, erreur)', () => {
  it('vide : explication, création et commande, sans filtres', async () => {
    renderApp('/missions', { mode: 'missions-empty' })
    expect(
      await screen.findByRole('heading', { name: 'Aucune mission en attente' }),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Nouvelle mission' })).toHaveLength(2)
    expect(screen.getAllByText('/mnemo:next')).toHaveLength(2)
    expect(screen.queryByRole('radiogroup', { name: 'Filtrer par statut' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Voir les missions archivées' }),
    ).not.toBeInTheDocument()
  })

  it('chargement : squelette', async () => {
    renderApp('/missions', { mode: 'loading' })
    expect(await screen.findByLabelText('Chargement des missions')).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('chargement : emplacement des compteurs déjà rendu, vide et masqué (pas de décalage)', async () => {
    renderApp('/missions', { mode: 'loading' })
    await screen.findByLabelText('Chargement des missions')
    for (const option of screen.getAllByRole('radio')) {
      const slot = option.querySelector('[aria-hidden="true"]')
      expect(slot).not.toBeNull()
      expect(slot).toBeEmptyDOMElement()
    }
  })

  it('erreur : message et Réessayer', async () => {
    renderApp('/missions', { mode: 'error' })
    expect(await screen.findByText('Impossible de charger les missions')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Réessayer/ })).toBeInTheDocument()
  })
})

const VALID_PROMPT = [
  '## Objectif',
  '',
  'Réduire le CLS de la page de recherche sous 0,05.',
  '',
  '## Constat',
  '',
  'Audit du 23 nov., commit `b52f1d0` : CLS mobile 0,21, bannière insérée après le rendu.',
  '',
  '## Fichiers',
  '',
  '- `app/pages/recherche.vue`',
  '',
  '## À faire',
  '',
  'Réserver la hauteur de la bannière avant son chargement.',
  '',
  '## Critères d’acceptation',
  '',
  '- CLS mobile ≤ 0,05 sur 3 mesures.',
].join('\n')

describe('Nouvelle mission', () => {
  it('crée la mission (prompt complet) et ouvre son détail', async () => {
    const { location } = renderApp('/missions')
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Nouvelle mission' }))
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle mission' })
    const create = within(dialog).getByRole('button', { name: 'Créer la mission' })

    await userEvent.type(within(dialog).getByLabelText('Titre'), 'Bannière sans CLS')
    await userEvent.type(
      within(dialog).getByLabelText('Résumé'),
      'CLS mobile 0,21 sur la recherche',
    )
    await userEvent.type(within(dialog).getByLabelText('Origine'), 'Audit perf · recherche')
    await userEvent.type(within(dialog).getByLabelText('Repo'), 'allovoisins/front')
    await userEvent.type(within(dialog).getByLabelText('Commit'), 'b52f1d0')

    const prompt = within(dialog).getByLabelText('Prompt')
    await userEvent.clear(prompt)
    expect(create).toBeDisabled()
    await userEvent.click(prompt)
    await userEvent.paste(VALID_PROMPT)
    expect(prompt).toHaveAttribute('aria-invalid', 'false')

    await userEvent.click(create)
    await waitFor(() => {
      expect(location().pathname).toBe('/missions/banniere-sans-cls')
    })
  })
})

describe('Missions : temps réel', () => {
  it('affiche « En direct » tant que le flux est ouvert, puis l’interruption', async () => {
    const services = createTestServices()
    renderApp('/missions', { services })
    await rows()
    expect(screen.getByRole('status')).toHaveTextContent('En direct')

    act(() => {
      services.live.setConnected(false)
    })
    expect(screen.getByRole('status')).toHaveTextContent('Temps réel interrompu')
  })

  it('une dépendante débloquée par la fin de son dernier prérequis est surlignée', async () => {
    const services = createTestServices()
    renderApp('/missions', { services })
    const ios = (await rows()).find((row) => row.textContent.includes('Passer l’app iOS'))
    expect(ios).toHaveTextContent('En attente')
    expect(ios).not.toHaveAttribute('data-changed')

    await act(async () => {
      await finishAsSession(services, 'auth-endpoint-session')
      services.live.emit({ kind: 'changed', domains: ['missions'] })
    })
    await waitFor(async () => {
      const row = (await rows()).find((item) => item.textContent.includes('Passer l’app iOS'))
      expect(row).toHaveAttribute('data-changed', 'true')
    })
    const row = (await rows()).find((item) => item.textContent.includes('Passer l’app iOS'))
    expect(row).toHaveTextContent('Prête')
  })
})
