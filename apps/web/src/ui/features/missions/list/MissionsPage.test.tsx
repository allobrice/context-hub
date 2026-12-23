import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { LCP_PROMPT } from '@mnemo/domain/fixtures/missions.ts'
import { MissionConflictError, MissionTransitionError } from '@mnemo/domain/missions/errors.ts'

import { RepositoryUnavailableError, UnauthorizedError } from '../../../../application/errors.ts'
import { finishAsSession } from '../../../../test/missionSession.ts'
import { createTestServices, renderApp } from '../../../../test/renderApp.tsx'

async function rows() {
  const list = await screen.findByRole('list', { name: 'Missions' })
  return within(list).getAllByRole('listitem')
}

/** Bouton d'une mission de la liste (nom : priorité, titre et méta). */
function rowButton(title: string) {
  const list = screen.getByRole('list', { name: 'Missions' })
  return within(list).getByRole('button', { name: new RegExp(escape(title)) })
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function radio(name: RegExp) {
  return screen.getByRole('radio', { name })
}

function preview() {
  return screen.findByRole('article')
}

const FIRST_OFFLINE = 'Mesurer la ligne de base perf de /v/, /r/ et de la home déconnectée'
const SECOND_OFFLINE = 'Rendre cachables (HTTP et bfcache) les pages déconnectées anonymes'

// Refonte UX (SPEC-UX §2) : la file s'ouvre sur « À valider » (lot « Perf déconnecté » : 10, plus
// une mission de l'audit). Maquette 31 : filtrée sur le lot de l'audit, la file retrouve ses
// missions.
describe('Missions : file (SPEC-UX §2)', () => {
  it('ouvre « À valider » par défaut, triée par priorité puis ancienneté', async () => {
    renderApp('/missions')
    const all = await rows()
    expect(all).toHaveLength(11)
    expect(radio(/^À valider/)).toHaveAttribute('aria-checked', 'true')
    expect(all[0]).toHaveTextContent('P1')
    expect(all[0]).toHaveTextContent(FIRST_OFFLINE)
    expect(all[0]).toHaveTextContent(
      'ilokyou · performance · allovoisins/ilokyou · expire dans 2 j',
    )
    // Statut implicite dans l'onglet : pas de badge « À valider » sur chaque ligne.
    expect(all[0]).not.toHaveTextContent('À valider')
    expect(all[4]).toHaveTextContent('P2')
    expect(all[10]).toHaveTextContent('Hydratation différée du footer')
    // Une case par mission à valider, nommée par son titre.
    expect(
      within(all[0] ?? document.body).getByRole('checkbox', {
        name: `Sélectionner : ${FIRST_OFFLINE}`,
      }),
    ).not.toBeChecked()
    expect(screen.getByText('Tri : priorité, puis ancienneté')).toBeInTheDocument()
    expect(screen.getByText('/mnemo:next')).toBeInTheDocument()
  })

  it('sans rien à valider, ouvre « Prêtes »', async () => {
    renderApp('/missions?repo=allovoisins/api')
    expect(await screen.findByText('Aucune mission prête.')).toBeVisible()
    expect(radio(/^Prêtes/)).toHaveAttribute('aria-checked', 'true')
  })

  it('onglet « Toutes » : statut, sous-ligne et état du code seulement s’il a changé', async () => {
    renderApp('/missions?filter=all')
    const all = await rows()
    expect(all).toHaveLength(20)
    const find = (title: string) => all.find((row) => row.textContent.includes(title))
    const lcp = find('Lazy-load du carrousel de la home')
    expect(lcp).toHaveTextContent('Prête')
    expect(lcp).toHaveTextContent('en attente d’une session')
    expect(lcp).not.toHaveTextContent('À jour')
    const fonts = find('Précharger TT Chocolates')
    expect(fonts).toHaveTextContent('En cours')
    expect(fonts).toHaveTextContent('web-2 · réservée 18 min')
    const ios = find('Passer l’app iOS au cookie de session')
    expect(ios).toHaveTextContent('En attente')
    expect(ios).toHaveTextContent('attend : auth-endpoint-session (en cours)')
    const vendor = find('Découper le chunk vendor (lodash, dayjs)')
    expect(vendor).toHaveTextContent('code d’origine : 2 fichiers modifiés')
    // Seules les missions à valider se cochent.
    expect(within(lcp ?? document.body).queryByRole('checkbox')).toBeNull()
  })

  it('affiche les compteurs de chaque onglet, sans « À traiter »', async () => {
    renderApp('/missions')
    await rows()
    const counts = { 'À valider': '11', Prêtes: '4', 'En cours': '2', Archivées: '3', Toutes: '20' }
    for (const [label, count] of Object.entries(counts)) {
      expect(within(radio(new RegExp(`^${label}`))).getByText(count)).toBeInTheDocument()
    }
    expect(screen.queryByRole('radio', { name: /^À traiter/ })).toBeNull()
  })

  it('changement d’onglet : file précédente gardée (atténuée, aria-busy) jusqu’à la réponse', async () => {
    const services = createTestServices()
    const list = services.missions.list.bind(services.missions)
    const answer = vi.spyOn(services.missions, 'list')
    renderApp('/missions?filter=to_validate', { services })
    expect(await rows()).toHaveLength(11)

    let release: () => void = () => undefined
    // Seule la file « Archivées » est retenue (l'aperçu lit aussi des files : dépendantes).
    answer.mockImplementation(async (query) => {
      if (query.filter === 'archived') {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return list(query)
    })
    await userEvent.click(radio(/^Archivées/))

    expect(screen.getByRole('list', { name: 'Missions' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByLabelText('Chargement des missions')).not.toBeInTheDocument()
    expect(await rows()).toHaveLength(11)

    release()
    await waitFor(async () => {
      expect(await rows()).toHaveLength(3)
    })
    expect(screen.getByRole('list', { name: 'Missions' })).toHaveAttribute('aria-busy', 'false')
  })

  it('lien selon SPEC §1 : ?status=draft ouvre l’onglet « À valider »', async () => {
    renderApp('/missions?status=draft')
    expect(await rows()).toHaveLength(11)
    expect(radio(/^À valider/)).toHaveAttribute('aria-checked', 'true')
  })

  it('change d’onglet dans l’URL en conservant les paramètres inconnus', async () => {
    const { location } = renderApp('/missions?mock=demo&filter=to_validate')
    await rows()
    await userEvent.click(radio(/^Archivées/))
    expect(new URLSearchParams(location().search).get('filter')).toBe('archived')
    expect(new URLSearchParams(location().search).get('mock')).toBe('demo')
    await waitFor(async () => {
      expect(await rows()).toHaveLength(3)
    })
    expect(rowButton('Servir les visuels de la home en AVIF')).toHaveTextContent('Terminée')
  })

  it('filtre par tag : chip retirable, commande et compteurs mis à jour', async () => {
    const { location } = renderApp('/missions?filter=all')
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
    expect(location().search).toBe('?filter=all')
    await waitFor(async () => {
      expect(await rows()).toHaveLength(20)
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
    const { location } = renderApp('/missions?filter=all')
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Repo' }))
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'allovoisins/ilokyou' }))
    expect(new URLSearchParams(location().search).get('repo')).toBe('allovoisins/ilokyou')
    expect(await screen.findByRole('button', { name: /Repo : allovoisins\/ilokyou/ })).toBeVisible()
    await waitFor(async () => {
      expect(await rows()).toHaveLength(10)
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
      'auth-sessions-2026-11Migration auth · sessions Nitro',
      'audit-perf-home-2026-11Audit perf · page d’accueil Nuxt',
    ])
    expect(within(menu).getByRole('menuitemradio', { name: 'Tous les lots' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await userEvent.click(
      within(menu).getByRole('menuitemradio', {
        name: 'audit-perf-home-2026-11 · Audit perf · page d’accueil Nuxt',
      }),
    )
    const params = new URLSearchParams(location().search)
    expect(params.get('batch')).toBe('audit-perf-home-2026-11')
    expect(params.get('filter')).toBe('ready')
    expect(params.get('tags')).toBe('perf')
    expect(params.get('mock')).toBe('1')
    expect(
      await screen.findByRole('button', { name: 'Lot : audit-perf-home-2026-11' }),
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
      screen.getByRole('menuitemradio', {
        name: 'auth-sessions-2026-11 · Migration auth · sessions Nitro',
      }),
    )
    expect(search().get('batch')).toBe('auth-sessions-2026-11')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Lot : auth-sessions-2026-11' }),
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Tous les lots' }))
    expect(search().get('batch')).toBeNull()
    expect(search().get('repo')).toBe('allovoisins/api')
  })

  it('mission déplacée : le menu montre son nouveau lot, plus l’ancien', async () => {
    const services = createTestServices()
    const { items } = await services.missions.list({
      filter: 'all',
      tags: [],
      repo: null,
      batchId: 'perf-deconnecte-2026-11',
    })
    for (const { slug } of items) {
      const { mission } = await services.missions.get(slug)
      const { title, summary, prompt, priority, tags, updatedAt } = mission
      await services.missions.update(slug, {
        title,
        summary,
        prompt,
        priority,
        tags,
        batchId: 'github-issues',
        expectedUpdatedAt: updatedAt,
      })
    }
    renderApp('/missions?filter=all', { services })
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Lot' }))
    const names = screen.getAllByRole('menuitemradio').map((item) => item.textContent)
    expect(names).toContain('github-issuesPerf déconnecté')
    expect(names.join()).not.toContain('perf-deconnecte-2026-11')
  })

  it('lien vers un lot absent des facettes : chip nommée par l’identifiant, retirable', async () => {
    renderApp('/missions?batch=lot-inconnu')
    expect(await screen.findByRole('button', { name: 'Lot : lot-inconnu' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retirer le filtre Lot' })).toBeInTheDocument()
  })

  it('un repo sans mission : message, filtres toujours disponibles', async () => {
    renderApp('/missions?repo=allovoisins/back&filter=all')
    expect(await screen.findByText('Aucune mission.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Retirer le filtre Repo' })).toBeInTheDocument()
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
    expect(origin).toHaveTextContent('Lot audit-perf-home-2026-11Audit perf · page d’accueil Nuxt')
    expect(origin).toHaveTextContent('Session perf-1 (Brice)')
    expect(origin).toHaveTextContent('allovoisins/front @ a41c9e2')
    expect(origin).toHaveTextContent('22 nov., 14:16')
    expect(
      within(origin).getByRole('img', {
        name: '6 missions : 1 terminée, 1 en cours, 2 prêtes, 1 à valider, 1 abandonnée',
      }),
    ).toBeInTheDocument()
    // Onglet « À valider » : la seule mission du lot à valider.
    expect(await rows()).toHaveLength(1)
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
    // Rien à valider dans ce lot : l'onglet « Prêtes » (web et iOS en attente).
    expect(await rows()).toHaveLength(2)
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

  it('maquette 31 : filtrée sur le lot de l’audit, la file retrouve ses compteurs', async () => {
    renderApp('/missions?batch=audit-perf-home-2026-11')
    expect(await rows()).toHaveLength(1)
    expect(within(radio(/^À valider/)).getByText('1')).toBeInTheDocument()
    expect(within(radio(/^Prêtes/)).getByText('2')).toBeInTheDocument()
    expect(within(radio(/^En cours/)).getByText('1')).toBeInTheDocument()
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
  /** Formulaire ouvert, champs obligatoires remplis. */
  async function openFilledForm() {
    const services = createTestServices()
    const created = vi.spyOn(services.missions, 'create')
    renderApp('/missions', { services })
    await rows()
    await userEvent.click(screen.getByRole('button', { name: 'Nouvelle mission' }))
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle mission' })
    const fill = async (label: string, value: string) => {
      await userEvent.click(within(dialog).getByLabelText(label))
      await userEvent.paste(value)
    }
    await fill('Titre', 'Bannière sans CLS')
    await fill('Résumé', 'CLS mobile 0,21 sur la recherche')
    await fill('Origine', 'Issues GitHub')
    await fill('Repo', 'allovoisins/front')
    await fill('Commit', 'b52f1d0')
    await userEvent.clear(within(dialog).getByLabelText('Prompt'))
    await fill('Prompt', VALID_PROMPT)
    return {
      created,
      fill,
      lot: within(dialog).getByLabelText('Lot'),
      submit: within(dialog).getByRole('button', { name: 'Créer la mission' }),
    }
  }

  it('lot saisi : la mission est créée dans ce lot, sans les espaces autour', async () => {
    const { created, fill, submit } = await openFilledForm()
    await fill('Lot', ' github-issues ')
    await userEvent.click(submit)
    await waitFor(() => {
      expect(created).toHaveBeenCalledWith(
        expect.objectContaining({ origin: { label: 'Issues GitHub', batchId: 'github-issues' } }),
      )
    })
  })

  it('lot facultatif : vide, la mission est créée hors lot', async () => {
    const { created, submit } = await openFilledForm()
    await userEvent.click(submit)
    await waitFor(() => {
      expect(created).toHaveBeenCalledWith(
        expect.objectContaining({ origin: { label: 'Issues GitHub', batchId: null } }),
      )
    })
  })

  it('lot au format invalide : signalé, création bloquée jusqu’à correction', async () => {
    const { fill, lot, submit } = await openFilledForm()
    await fill('Lot', 'issues github')
    expect(lot).toHaveAttribute('aria-invalid', 'true')
    expect(lot).toHaveAccessibleDescription(/Format invalide/)
    expect(submit).toBeDisabled()

    await userEvent.clear(lot)
    await fill('Lot', 'issues-github')
    expect(lot).toHaveAttribute('aria-invalid', 'false')
    expect(submit).toBeEnabled()
  })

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
    // Deux régions `status` : l'indicateur et l'annonce de copie de la commande `/mnemo:next`.
    expect(screen.getByText('En direct')).toHaveAttribute('role', 'status')

    act(() => {
      services.live.setConnected(false)
    })
    expect(screen.getByText('Temps réel interrompu')).toHaveAttribute('role', 'status')
  })

  it('une dépendante débloquée par la fin de son dernier prérequis est surlignée', async () => {
    const services = createTestServices()
    renderApp('/missions?filter=all', { services })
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

describe('Missions : aperçu (SPEC-UX §2, maquette 02)', () => {
  it('affiche la première mission : statut, portée, échéance, code, résumé, origine', async () => {
    renderApp('/missions')
    const article = await preview()
    expect(within(article).getByRole('heading', { level: 2 })).toHaveTextContent(FIRST_OFFLINE)
    expect(rowButton(FIRST_OFFLINE)).toHaveAttribute('aria-current', 'true')
    expect(article).toHaveTextContent(
      'portée équipe · expire dans 2 j · code d’origine à jour (0c40735)',
    )
    expect(within(article).getByRole('heading', { name: 'Constat' })).toBeVisible()
    expect(article).toHaveTextContent(
      'Lighthouse mobile en médianes (5 runs) sur trois pages déconnectées legacy.',
    )
    expect(within(article).getByRole('heading', { name: 'Ce que la session fera' })).toBeVisible()
    expect(article).toHaveTextContent('Scan : aucun secret, aucune instruction suspecte')
    expect(article).toHaveTextContent(
      'créée par perf-1 (Brice) · origine « Perf déconnecté » · lot perf-deconnecte-2026-11',
    )
    expect(
      within(article).getByRole('button', { name: /Valider et passer à la suivante/ }),
    ).toBeVisible()
    expect(within(article).getByRole('button', { name: /Modifier/ })).toBeVisible()
    expect(within(article).getByRole('button', { name: 'Rejeter…' })).toBeVisible()
  })

  it('« Lire le prompt complet » déplie le prompt', async () => {
    renderApp('/missions')
    const article = await preview()
    const toggle = within(article).getByRole('button', { name: 'Lire le prompt complet' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(article).getByText('Appliquer le correctif, puis mesurer avant et après.'),
    ).toBeVisible()
  })

  it('cliquer une mission l’affiche et l’écrit dans l’URL ; l’URL rechargée la retrouve', async () => {
    const { location } = renderApp('/missions')
    await rows()
    await userEvent.click(rowButton(SECOND_OFFLINE))
    expect(new URLSearchParams(location().search).get('mission')).toBe('perf-deconnecte-2')
    expect(within(await preview()).getByRole('heading', { level: 2 })).toHaveTextContent(
      SECOND_OFFLINE,
    )
  })

  it('URL rechargée : la mission demandée est affichée ; absente de la liste, la première', async () => {
    renderApp('/missions?filter=to_validate&mission=perf-deconnecte-3')
    await rows()
    expect(rowButton('Retirer le délai volontaire du splash')).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('une mission absente de l’onglet retombe sur la première', async () => {
    renderApp('/missions?filter=to_validate&mission=perf-lcp-carrousel')
    await rows()
    expect(rowButton(FIRST_OFFLINE)).toHaveAttribute('aria-current', 'true')
  })

  it('« Ouvrir la page de la mission » : un seul lien, en tête de l’aperçu, mène au détail', async () => {
    const { location } = renderApp('/missions')
    const article = await preview()
    const links = within(article).getAllByRole('link', { name: 'Ouvrir la page de la mission' })
    expect(links).toHaveLength(1)
    const title = within(article).getByRole('heading', { level: 2 })
    // Avant le titre dans l'ordre du document : dans l'en-tête, pas en pied d'aperçu.
    expect(links[0]?.compareDocumentPosition(title) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await userEvent.click(
      within(article).getByRole('link', { name: 'Ouvrir la page de la mission' }),
    )
    await waitFor(() => {
      expect(location().pathname).toBe('/missions/perf-deconnecte-1')
    })
  })
})

describe('Missions : validation', () => {
  it('« Valider et passer à la suivante » valide, affiche la suivante, y met le focus et l’annonce', async () => {
    const services = createTestServices()
    const validate = vi.spyOn(services.missions, 'validate')
    const { location } = renderApp('/missions', { services })
    const article = await preview()
    await userEvent.click(
      within(article).getByRole('button', { name: /Valider et passer à la suivante/ }),
    )
    await waitFor(() => {
      expect(rowButton(SECOND_OFFLINE)).toHaveFocus()
    })
    expect(validate).toHaveBeenCalledWith('perf-deconnecte-1', expect.any(String))
    expect(rowButton(SECOND_OFFLINE)).toHaveAttribute('aria-current', 'true')
    expect(new URLSearchParams(location().search).get('mission')).toBe('perf-deconnecte-2')
    expect(await rows()).toHaveLength(10)
    expect(screen.getByText(`Mission validée. Suivante : ${SECOND_OFFLINE}`)).toBeInTheDocument()
  })

  it('validation en lot : un conflit reste coché et affiché, les autres sont validées', async () => {
    const services = createTestServices()
    const validate = services.missions.validate.bind(services.missions)
    vi.spyOn(services.missions, 'validate').mockImplementation((slug, updatedAt) =>
      slug === 'perf-deconnecte-2'
        ? Promise.reject(new MissionConflictError(slug, '2026-11-23T10:00:00.000Z'))
        : validate(slug, updatedAt),
    )
    renderApp('/missions', { services })
    await rows()
    for (const title of [FIRST_OFFLINE, SECOND_OFFLINE, 'Retirer le délai volontaire du splash']) {
      await userEvent.click(
        screen.getByRole('checkbox', { name: new RegExp(`Sélectionner : ${escape(title)}`) }),
      )
    }
    expect(screen.getByText('3 sélectionnées')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Valider la sélection' }))

    expect(
      await screen.findByText('2 validées, 1 a changé depuis : à revoir', {
        selector: 'p:not([aria-live])',
      }),
    ).toBeVisible()
    await waitFor(async () => {
      expect(await rows()).toHaveLength(9)
    })
    await waitFor(() => {
      expect(rowButton(SECOND_OFFLINE)).toHaveAttribute('aria-current', 'true')
    })
    expect(screen.getByRole('checkbox', { name: `Sélectionner : ${SECOND_OFFLINE}` })).toBeChecked()
    expect(screen.getByText('1 sélectionnée')).toBeVisible()
  })

  it('« Tout sélectionner » coche toutes les missions à valider', async () => {
    renderApp('/missions')
    await rows()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }))
    expect(screen.getByText('11 sélectionnées')).toBeVisible()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }))
    expect(screen.getByText('Tri : priorité, puis ancienneté')).toBeVisible()
  })

  it('plus rien à valider : message, et le focus y va', async () => {
    const services = createTestServices()
    renderApp('/missions?repo=allovoisins/front&filter=to_validate', { services })
    const article = await preview()
    expect(await rows()).toHaveLength(1)
    await userEvent.click(
      within(article).getByRole('button', { name: /Valider et passer à la suivante/ }),
    )
    const message = await screen.findByText(
      'Plus rien à valider. Les sessions peuvent prendre les missions prêtes.',
    )
    await waitFor(() => {
      expect(message).toHaveFocus()
    })
  })
})

describe('Missions : raccourcis clavier', () => {
  it('J / K naviguent, X coche, V valide, Échap vide la sélection', async () => {
    const { location } = renderApp('/missions')
    await preview()
    rowButton(FIRST_OFFLINE).focus()
    await userEvent.keyboard('j')
    await waitFor(() => {
      expect(new URLSearchParams(location().search).get('mission')).toBe('perf-deconnecte-2')
    })
    await waitFor(() => {
      expect(rowButton(SECOND_OFFLINE)).toHaveFocus()
    })
    await userEvent.keyboard('{ArrowUp}')
    await waitFor(() => {
      expect(new URLSearchParams(location().search).get('mission')).toBe('perf-deconnecte-1')
    })
    await userEvent.keyboard('k')
    await waitFor(() => {
      expect(new URLSearchParams(location().search).get('mission')).toBe('perf-deconnecte-1')
    })

    await userEvent.keyboard('x')
    expect(screen.getByRole('checkbox', { name: `Sélectionner : ${FIRST_OFFLINE}` })).toBeChecked()
    await userEvent.keyboard('{Escape}')
    expect(
      screen.getByRole('checkbox', { name: `Sélectionner : ${FIRST_OFFLINE}` }),
    ).not.toBeChecked()

    await within(await preview()).findByRole('heading', { name: FIRST_OFFLINE })
    await userEvent.keyboard('v')
    await waitFor(async () => {
      expect(await rows()).toHaveLength(10)
    })
    // La file relue précède le passage à la suivante (fin de la mutation).
    await waitFor(() => {
      expect(rowButton(SECOND_OFFLINE)).toHaveAttribute('aria-current', 'true')
    })
  })

  it('E ouvre « Modifier » ; dans un champ, les raccourcis sont ignorés', async () => {
    const services = createTestServices()
    const validate = vi.spyOn(services.missions, 'validate')
    const { location } = renderApp('/missions', { services })
    await within(await preview()).findByRole('heading', { name: FIRST_OFFLINE })
    rowButton(FIRST_OFFLINE).focus()
    await userEvent.keyboard('e')
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la mission' })
    const title = within(dialog).getByLabelText('Titre')
    await userEvent.click(title)
    await userEvent.keyboard('jkvx')
    expect(title).toHaveValue(`${FIRST_OFFLINE}jkvx`)
    expect(new URLSearchParams(location().search).get('mission')).toBeNull()
    expect(validate).not.toHaveBeenCalled()
  })

  it('Entrée ouvre la page de la mission affichée', async () => {
    const { location } = renderApp('/missions')
    await preview()
    rowButton(FIRST_OFFLINE).focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => {
      expect(location().pathname).toBe('/missions/perf-deconnecte-1')
    })
  })
})

describe('Missions : sous 1100 px', () => {
  /** Sous 1100 px : la media query de la page correspond (sans assertion de type). */
  function narrow() {
    const original = window.matchMedia.bind(window)
    const spy = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const list = original(query)
      Object.defineProperty(list, 'matches', { value: query === '(max-width: 1099px)' })
      return list
    })
    onTestFinished(() => {
      spy.mockRestore()
    })
  }

  it('liste seule ; une mission ouvre l’aperçu plein écran, « Retour » ramène à la ligne', async () => {
    narrow()
    const { location } = renderApp('/missions')
    await rows()
    expect(screen.queryByRole('article')).toBeNull()
    await userEvent.click(rowButton(SECOND_OFFLINE))
    const article = await preview()
    expect(screen.queryByRole('list', { name: 'Missions' })).toBeNull()
    await waitFor(() => {
      expect(within(article).getByRole('heading', { level: 2 })).toHaveFocus()
    })
    await userEvent.click(within(article).getByRole('button', { name: 'Retour à la liste' }))
    expect(new URLSearchParams(location().search).get('mission')).toBeNull()
    await waitFor(() => {
      expect(rowButton(SECOND_OFFLINE)).toHaveFocus()
    })
  })

  it('liste seule : flèches et J / K déplacent le focus sans ouvrir l’aperçu ; X coche la ligne', async () => {
    narrow()
    const { location } = renderApp('/missions')
    await rows()
    rowButton(FIRST_OFFLINE).focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(rowButton(SECOND_OFFLINE)).toHaveFocus()
    await userEvent.keyboard('j')
    expect(rowButton('Retirer le délai volontaire du splash')).toHaveFocus()
    await userEvent.keyboard('k')
    expect(rowButton(SECOND_OFFLINE)).toHaveFocus()
    expect(rowButton(SECOND_OFFLINE)).toHaveAttribute('tabindex', '0')
    expect(screen.queryByRole('article')).toBeNull()
    expect(new URLSearchParams(location().search).get('mission')).toBeNull()
    await userEvent.keyboard('x')
    expect(screen.getByRole('checkbox', { name: `Sélectionner : ${SECOND_OFFLINE}` })).toBeChecked()
  })

  it('aperçu ouvert : J passe à la mission suivante et met le focus sur son titre', async () => {
    narrow()
    renderApp('/missions?filter=to_validate&mission=perf-deconnecte-1')
    const article = await preview()
    within(article)
      .getByRole('button', { name: /Modifier/ })
      .focus()
    await userEvent.keyboard('j')
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: SECOND_OFFLINE })).toHaveFocus()
    })
  })
})

describe('Missions : robustesse', () => {
  it('raccourcis hors de la zone liste + aperçu : sans effet (WCAG 2.1.4)', async () => {
    const services = createTestServices()
    const validate = vi.spyOn(services.missions, 'validate')
    renderApp('/missions', { services })
    await within(await preview()).findByRole('heading', { name: FIRST_OFFLINE })
    radio(/^À valider/).focus()
    await userEvent.keyboard('vj')
    expect(validate).not.toHaveBeenCalled()
    expect(rowButton(FIRST_OFFLINE)).toHaveAttribute('aria-current', 'true')
  })

  it('la mission affichée quitte la liste en direct : elle reste affichée, avec un avis', async () => {
    const services = createTestServices()
    renderApp('/missions?filter=to_validate&mission=perf-deconnecte-2', { services })
    const article = await preview()
    await within(article).findByRole('heading', { name: SECOND_OFFLINE })
    await act(async () => {
      await services.missions.validate('perf-deconnecte-2')
      services.live.emit({ kind: 'changed', domains: ['missions'] })
    })
    await waitFor(async () => {
      expect(await rows()).toHaveLength(10)
    })
    expect(await screen.findByText(/Cette mission n’est plus dans cet onglet/)).toBeVisible()
    expect(within(await preview()).getByRole('heading', { level: 2 })).toHaveTextContent(
      SECOND_OFFLINE,
    )
    expect(screen.getByText('La mission affichée n’est plus dans cet onglet.')).toBeInTheDocument()
    // Plus à valider : V ne valide pas une autre mission à sa place.
    const validate = vi.spyOn(services.missions, 'validate')
    rowButton(FIRST_OFFLINE).focus()
    await userEvent.keyboard('v')
    expect(validate).not.toHaveBeenCalled()
  })

  it('lot avec un refus autre qu’un conflit : compté et détaillé avec sa raison', async () => {
    const services = createTestServices()
    const validate = services.missions.validate.bind(services.missions)
    vi.spyOn(services.missions, 'validate').mockImplementation((slug, updatedAt) =>
      slug === 'perf-deconnecte-1'
        ? Promise.reject(new RepositoryUnavailableError('HTTP_503', 'indisponible', 'req-2'))
        : validate(slug, updatedAt),
    )
    renderApp('/missions', { services })
    await rows()
    for (const title of [FIRST_OFFLINE, SECOND_OFFLINE]) {
      await userEvent.click(
        screen.getByRole('checkbox', { name: new RegExp(`Sélectionner : ${escape(title)}`) }),
      )
    }
    await userEvent.click(screen.getByRole('button', { name: 'Valider la sélection' }))
    expect(
      await screen.findByText('1 validée, 1 refusée', { selector: 'p:not([aria-live])' }),
    ).toBeVisible()
    expect(screen.getByText(new RegExp(`^${escape(FIRST_OFFLINE)} : `))).toBeVisible()
    expect(screen.getByRole('checkbox', { name: `Sélectionner : ${FIRST_OFFLINE}` })).toBeChecked()
  })

  it('lot interrompu (session expirée) : message annoncé, bouton toujours focalisable', async () => {
    const services = createTestServices()
    vi.spyOn(services.missions, 'validate').mockRejectedValue(new UnauthorizedError())
    renderApp('/missions', { services })
    await rows()
    await userEvent.click(screen.getByRole('checkbox', { name: `Sélectionner : ${FIRST_OFFLINE}` }))
    const button = screen.getByRole('button', { name: 'Valider la sélection' })
    await userEvent.click(button)
    const messages = await screen.findAllByText(/^Validation interrompue : /)
    expect(messages.length).toBeGreaterThanOrEqual(2)
    expect(button).not.toBeDisabled()
  })
})
