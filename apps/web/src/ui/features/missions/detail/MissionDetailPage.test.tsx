import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AUTH_BATCH_ID, LCP_PROMPT } from '@mnemo/domain/fixtures/missions.ts'
import { DEMO_NOW } from '@mnemo/domain/fixtures/now.ts'
import { MissionNotFoundError } from '@mnemo/domain/missions/errors.ts'

import type { CreateMissionCommand } from '../../../../application/ports/MissionRepository.ts'
import { RepositoryUnavailableError } from '../../../../application/errors.ts'
import { finishAsSession } from '../../../../test/missionSession.ts'
import { createTestServices, renderApp } from '../../../../test/renderApp.tsx'

const READY = '/missions/perf-lcp-carrousel'
const DRAFT = '/missions/perf-hydratation-footer'
const IN_PROGRESS = '/missions/perf-precharger-polices'
const STALE = '/missions/perf-decouper-chunk-vendor'
const DONE = '/missions/perf-images-avif'
const DROPPED = '/missions/perf-prefetch-liens'

async function title(name: string) {
  return screen.findByRole('heading', { level: 1, name })
}

/** Ligne de méta de l'en-tête : badge de statut, tags, repo, portée, échéance. */
function meta(): HTMLElement {
  const scope = screen.getByText(/^Portée /)
  if (scope.parentElement === null) throw new Error('méta absente')
  return scope.parentElement
}

function headerButtons(): string[] {
  const header = screen.getByRole('heading', { level: 1 }).closest('header')
  if (header === null) throw new Error('en-tête absent')
  return within(header)
    .queryAllByRole('button')
    .map((button) => button.textContent)
}

function currentStep(): HTMLElement | undefined {
  const timeline = screen.getByRole('list', { name: 'Cycle de vie de la mission' })
  return within(timeline)
    .getAllByRole('listitem')
    .find((item) => item.getAttribute('aria-current') === 'step')
}

function history(): string[] {
  const list = screen.getByRole('list', { name: 'Historique, du plus récent au plus ancien' })
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.firstElementChild?.textContent ?? '')
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

/** « Rejeter… », une fois vérifiées les missions qui en dépendent (indisponible pendant ce temps). */
async function availableReject(): Promise<HTMLElement> {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Rejeter…' })).not.toHaveAttribute('aria-disabled')
  })
  return screen.getByRole('button', { name: 'Rejeter…' })
}

/** Mission du lot « Migration auth », créée par un humain (prête directement). */
function authBatchMission(title: string, dependsOn: readonly string[]): CreateMissionCommand {
  return {
    title,
    summary: 'Créée par le test',
    prompt: LCP_PROMPT,
    priority: 'P2',
    tags: ['auth'],
    scope: { kind: 'team', team: 'allovoisins' },
    origin: { label: 'Migration auth · sessions Nitro', batchId: AUTH_BATCH_ID },
    codeRef: { repo: 'allovoisins/front', commit: 'c7d2f10', files: [] },
    linkedContextIds: [],
    dependsOn: [...dependsOn],
    workspace: null,
  }
}

describe('Mission : détail prête (maquette 35)', () => {
  it('en-tête, frise, prompt rendu, contexte lié et colonne de droite', async () => {
    renderApp(READY)
    await title('Lazy-load du carrousel de la home')
    expect(screen.getByRole('navigation', { name: 'Fil d’Ariane' })).toHaveTextContent(
      'Missions/perf-lcp-carrousel',
    )
    expect(screen.getByRole('link', { name: 'Missions' })).toHaveAttribute('href', '/missions')
    expect(screen.getByTitle('Priorité P1')).toHaveTextContent('P1')
    expect(meta()).toHaveTextContent(
      'Prêteperflcpnuxtallovoisins/front·Portée équipe·expire dans 13 j',
    )
    expect(headerButtons()).toEqual(['Abandonner…', 'Modifier'])
    expect(currentStep()).toHaveTextContent('Prête (étape actuelle)validée par Brice')

    const prompt = screen.getByRole('article', { name: 'Prompt de la mission' })
    expect(prompt).toHaveTextContent(/≈ \d+ tokens · autonome/)
    expect(within(prompt).getByRole('heading', { name: 'Objectif' })).toBeInTheDocument()
    expect(within(prompt).getByRole('link', { name: /Conventions Nuxt 4/ })).toHaveAttribute(
      'href',
      '/contexts/ctx-nuxt-conventions',
    )
    // Une seule mention du contexte lié (maquettes 34–36, 39) : la ligne « Contexte lié : … ».
    expect(prompt.textContent.match(/Conventions Nuxt 4 — composables/g)).toHaveLength(1)
    expect(within(prompt).queryByRole('heading', { name: 'Contextes liés' })).toBeNull()
    expect(region('Résultat')).toHaveTextContent(
      'Pas encore de résultat. La session qui traitera la mission le renseignera à la fin',
    )

    const take = region('Prendre depuis Claude Code')
    expect(within(take).getByText('/mnemo:take perf-lcp-carrousel')).toBeInTheDocument()
    expect(within(take).getByText('/mnemo:next perf')).toBeInTheDocument()
    expect(within(take).getAllByRole('listitem')).toHaveLength(4)
    expect(screen.queryByRole('region', { name: 'Prise en charge' })).not.toBeInTheDocument()

    const code = region('Code d’origine')
    expect(within(code).getAllByText('inchangé')).toHaveLength(3)
    const origin = region('Origine et sécurité')
    expect(origin).toHaveTextContent('Session perf-1 (Brice)')
    expect(origin).toHaveTextContent('Aucun secret, aucune instruction suspecte')
    expect(origin).toHaveTextContent('Validée par Brice le 22 nov.')
    expect(history()).toEqual(['Validée par Brice', 'Créée par perf-1 depuis l’audit perf'])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('le prompt est rendu sans HTML brut', async () => {
    const services = createTestServices()
    const { mission } = await services.missions.get('perf-lcp-carrousel')
    await services.missions.update('perf-lcp-carrousel', {
      title: mission.title,
      summary: mission.summary,
      priority: mission.priority,
      tags: mission.tags,
      batchId: mission.origin.batchId,
      prompt: `${LCP_PROMPT}\n\n<script>window.pwned = 1</script>\n\n<img src="https://evil.test/x.png" onerror="alert(1)"> <b>gras</b>`,
      expectedUpdatedAt: mission.updatedAt,
    })
    const { container } = renderApp(READY, { services })
    await title('Lazy-load du carrousel de la home')
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('b')).toBeNull()
    expect(screen.queryByText(/pwned/)).not.toBeInTheDocument()
  })

  it('Abandonner exige une raison puis archive la mission', async () => {
    renderApp(READY)
    await title('Lazy-load du carrousel de la home')
    await userEvent.click(screen.getByRole('button', { name: 'Abandonner…' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Abandonner la mission ?' })
    const confirm = within(dialog).getByRole('button', { name: 'Abandonner la mission' })
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('Raison (requise)'), '   ')
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('Raison (requise)'), 'Déjà corrigé')
    await userEvent.click(confirm)

    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Abandonnée/)
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(region('Résultat')).toHaveTextContent('Déjà corrigé')
    expect(headerButtons()).toEqual(['Rouvrir'])
    expect(history()[0]).toBe('Abandonnée par Brice')
  })

  it('Abandonner une mission modifiée entre-temps : refusé, message dans le dialog', async () => {
    const services = createTestServices()
    renderApp(READY, { services })
    await title('Lazy-load du carrousel de la home')
    await userEvent.click(screen.getByRole('button', { name: 'Abandonner…' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Abandonner la mission ?' })
    await userEvent.type(within(dialog).getByLabelText('Raison (requise)'), 'Déjà corrigé')

    // Pendant que le dialog est ouvert, quelqu'un d'autre modifie la mission.
    const { mission } = await services.missions.get('perf-lcp-carrousel')
    await services.missions.update('perf-lcp-carrousel', {
      title: mission.title,
      summary: mission.summary,
      prompt: mission.prompt,
      priority: 'P3',
      tags: mission.tags,
      batchId: mission.origin.batchId,
      expectedUpdatedAt: mission.updatedAt,
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Abandonner la mission' }))

    expect(
      await within(dialog).findByText(
        'La mission a été modifiée entre-temps : rechargez-la avant de réessayer.',
      ),
    ).toBeInTheDocument()
    // Non abandonnée ; validée puis modifiée par l'autre, elle est repassée à valider.
    expect((await services.missions.get('perf-lcp-carrousel')).mission.status).toBe('draft')
  })

  it('Modifier ouvre le formulaire d’édition', async () => {
    renderApp(READY)
    await title('Lazy-load du carrousel de la home')
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }))
    expect(screen.getByRole('dialog', { name: 'Modifier la mission' })).toBeInTheDocument()
  })

  it('Modifier : le lot est prérempli et se change', async () => {
    const services = createTestServices()
    renderApp(READY, { services })
    await title('Lazy-load du carrousel de la home')
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }))
    const dialog = screen.getByRole('dialog', { name: 'Modifier la mission' })
    const lot = within(dialog).getByLabelText('Lot')
    expect(lot).toHaveValue('audit-perf-home-2026-11')
    await userEvent.clear(lot)
    await userEvent.type(lot, 'github-issues')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Modifier la mission' })).toBeNull()
    })
    expect((await services.missions.get('perf-lcp-carrousel')).mission.origin.batchId).toBe(
      'github-issues',
    )
  })

  it('Modifier une mission à prérequis : lot non modifiable, avec la raison', async () => {
    renderApp('/missions/auth-session-ios')
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier' }))
    const lot = within(screen.getByRole('dialog')).getByLabelText('Lot')
    expect(lot).toBeDisabled()
    expect(lot).toHaveAccessibleDescription(/a des prérequis/)
  })
})

describe('Mission : à valider (maquette 34)', () => {
  it('bandeau de validation, actions et origine en attente', async () => {
    renderApp(DRAFT)
    await title('Hydratation différée du footer')
    expect(meta()).toHaveTextContent(/^À valider/)
    expect(headerButtons()).toEqual(['Rejeter…', 'Modifier', 'Valider la mission'])
    expect(screen.getByText('Validation requise.').parentElement).toHaveTextContent(
      'Cette mission a été écrite par une session et sera exécutée par d’autres, en portée équipe.',
    )
    expect(currentStep()).toHaveTextContent('À valider (étape actuelle)écrite par perf-1')
    expect(region('Origine et sécurité')).toHaveTextContent('En attente (portée équipe)')
    expect(
      screen.queryByRole('region', { name: 'Prendre depuis Claude Code' }),
    ).not.toBeInTheDocument()
  })

  it('« Rejeter… » indisponible tant que les missions qui en dépendent ne sont pas lues', async () => {
    const services = createTestServices()
    vi.spyOn(services.missions, 'list').mockReturnValue(new Promise(() => undefined))
    renderApp(DRAFT, { services })
    await title('Hydratation différée du footer')
    const reject = await screen.findByRole('button', {
      name: 'Rejeter…',
      description: 'Vérification des missions qui en dépendent…',
    })
    expect(reject).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(reject)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('« Rejeter… » garde le focus clavier quand la vérification se termine', async () => {
    const services = createTestServices()
    const list = services.missions.list.bind(services.missions)
    let release: () => void = () => undefined
    const checked = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(services.missions, 'list').mockImplementation(async (query) => {
      await checked
      return list(query)
    })
    renderApp(DRAFT, { services })
    await title('Hydratation différée du footer')
    const reject = screen.getByRole('button', { name: 'Rejeter…' })
    expect(reject).toHaveAttribute('aria-disabled', 'true')
    act(() => {
      reject.focus()
    })
    release()
    await waitFor(() => {
      expect(reject).not.toHaveAttribute('aria-disabled')
    })
    expect(screen.getByRole('button', { name: 'Rejeter…' })).toBe(reject)
    expect(reject).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('alertdialog', { name: 'Rejeter la mission ?' })).toBeInTheDocument()
  })

  it('lecture des dépendantes en échec : « Rejeter… » reste disponible (le serveur tranche)', async () => {
    const services = createTestServices()
    const list = vi
      .spyOn(services.missions, 'list')
      .mockRejectedValue(new RepositoryUnavailableError('HTTP_503', 'indisponible', 'req-1'))
    renderApp(DRAFT, { services })
    await title('Hydratation différée du footer')
    await waitFor(() => {
      expect(list).toHaveBeenCalled()
    })
    await userEvent.click(await availableReject())
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('Valider rend la mission prête', async () => {
    renderApp(DRAFT)
    await title('Hydratation différée du footer')
    await userEvent.click(screen.getByRole('button', { name: 'Valider la mission' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
    expect(screen.queryByText('Validation requise.')).not.toBeInTheDocument()
    expect(history()[0]).toBe('Validée par Brice')
    expect(currentStep()).toHaveTextContent('Prête (étape actuelle)validée par Brice')
    expect(region('Prendre depuis Claude Code')).toBeInTheDocument()
  })

  it('Valider ne redemande pas le détail renvoyé ; la sidebar est rechargée', async () => {
    const services = createTestServices()
    const get = vi.spyOn(services.missions, 'get')
    const overview = vi.spyOn(services.overview, 'getOverview')
    renderApp(DRAFT, { services })
    await title('Hydratation différée du footer')
    const overviewCalls = overview.mock.calls.length
    await userEvent.click(screen.getByRole('button', { name: 'Valider la mission' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
    await waitFor(() => {
      expect(overview.mock.calls.length).toBeGreaterThan(overviewCalls)
    })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('Rejeter (raison facultative) supprime la mission et revient à la file', async () => {
    const { location, services } = renderApp(DRAFT)
    await title('Hydratation différée du footer')
    await userEvent.click(await availableReject())
    const dialog = screen.getByRole('alertdialog', { name: 'Rejeter la mission ?' })
    await userEvent.type(within(dialog).getByLabelText('Raison (facultative)'), 'Hors périmètre')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rejeter la mission' }))

    await waitFor(() => {
      expect(location().pathname).toBe('/missions')
    })
    await expect(services.missions.get('perf-hydratation-footer')).rejects.toBeInstanceOf(
      MissionNotFoundError,
    )
  })

  it('Annuler un rejet ne change rien', async () => {
    renderApp(DRAFT)
    await title('Hydratation différée du footer')
    await userEvent.click(await availableReject())
    await userEvent.click(screen.getByRole('button', { name: 'Annuler' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(meta()).toHaveTextContent(/^À valider/)
  })
})

describe('Mission : lot à dépendances (Migration auth)', () => {
  const IOS = '/missions/auth-session-ios'
  const WEB = '/missions/auth-session-web'

  it('en attente : statut « En attente », pas de prise, prérequis liés avec leur statut', async () => {
    renderApp(IOS)
    await title('Passer l’app iOS au cookie de session')
    expect(meta()).toHaveTextContent(/^En attente/)
    expect(headerButtons()).toEqual(['Abandonner…', 'Modifier'])
    expect(
      screen.queryByRole('region', { name: 'Prendre depuis Claude Code' }),
    ).not.toBeInTheDocument()

    const prerequisites = region('Prérequis')
    expect(prerequisites).toHaveTextContent('1/2 terminé')
    const rows = within(prerequisites).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Publier le contrat de POST /auth/sessionauth-contrat-sessionTerminée',
      'Implémenter POST /auth/sessionauth-endpoint-sessionEn cours',
    ])
    expect(
      within(prerequisites).getByRole('link', { name: 'Implémenter POST /auth/session' }),
    ).toHaveAttribute('href', '/missions/auth-endpoint-session')
    expect(prerequisites).toHaveTextContent(
      'En attente : 1 prérequis non terminé. La mission pourra être prise quand tous seront terminés.',
    )
    // Retenue par un prérequis vivant, elle n'expire pas : pas de décompte.
    expect(meta()).toHaveTextContent('échéance suspendue')
  })

  it('prérequis abandonné : le panneau dit qu’il faut le rouvrir, la mission ne se débloquera pas seule', async () => {
    const services = createTestServices()
    const prereq = await services.missions.create(authBatchMission('Prérequis abandonné', []))
    const dependent = await services.missions.create(
      authBatchMission('Dépendante bloquée', [prereq.mission.slug]),
    )
    await services.missions.drop(prereq.mission.slug, 'Plus utile', prereq.mission.updatedAt)
    renderApp(`/missions/${dependent.mission.slug}`, { services })
    await title('Dépendante bloquée')
    expect(meta()).toHaveTextContent(/^En attente/)
    expect(region('Prérequis')).toHaveTextContent(
      'Un prérequis a été abandonné : rouvrez-le pour que cette mission puisse être prise, ou abandonnez-la.',
    )
    expect(region('Prérequis')).not.toHaveTextContent(
      'pourra être prise quand tous seront terminés',
    )
  })

  it('rouvrir un prérequis remet aussitôt sa dépendante en attente (détail déjà en cache)', async () => {
    const { router } = renderApp(WEB)
    await title('Brancher le front sur la session Nitro')
    expect(meta()).toHaveTextContent(/^Prête/)
    await userEvent.click(
      within(region('Prérequis')).getByRole('link', {
        name: 'Publier le contrat de POST /auth/session',
      }),
    )
    await title('Publier le contrat de POST /auth/session')
    await userEvent.click(screen.getByRole('button', { name: 'Rouvrir' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })

    await act(() => router.navigate(-1))
    await title('Brancher le front sur la session Nitro')
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^En attente/)
    })
    expect(region('Prérequis')).toHaveTextContent('0/1 terminé')
    expect(
      screen.queryByRole('region', { name: 'Prendre depuis Claude Code' }),
    ).not.toBeInTheDocument()
  })

  it('suivre un prérequis ouvre sa mission', async () => {
    const { location } = renderApp(IOS)
    await title('Passer l’app iOS au cookie de session')
    await userEvent.click(
      within(region('Prérequis')).getByRole('link', {
        name: 'Publier le contrat de POST /auth/session',
      }),
    )
    await title('Publier le contrat de POST /auth/session')
    expect(location().pathname).toBe('/missions/auth-contrat-session')
  })

  it('workspace rattaché : lien vers son journal dans « Origine et sécurité »', async () => {
    renderApp(IOS)
    await title('Passer l’app iOS au cookie de session')
    const origin = region('Origine et sécurité')
    expect(
      await within(origin).findByRole('link', {
        name: 'Migration de l’auth vers les sessions Nitro',
      }),
    ).toHaveAttribute('href', '/workspaces/migration-auth')
  })

  it('workspace hors de portée du lecteur : ni ligne ni lien, une fois la liste reçue', async () => {
    const services = createTestServices('ws-empty')
    const list = vi.spyOn(services.workspaces, 'list')
    renderApp(IOS, { services })
    await title('Passer l’app iOS au cookie de session')
    await waitFor(() => {
      expect(list).toHaveReturned()
    })
    // Absents aussi AVANT la réponse : attendre qu'elle soit reçue, puis rendue (les notifications
    // de TanStack Query passent par un setTimeout 0).
    await act(async () => {
      await list.mock.results[0]?.value
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const origin = region('Origine et sécurité')
    expect(within(origin).queryByText('Workspace')).not.toBeInTheDocument()
    expect(within(origin).queryByRole('link')).not.toBeInTheDocument()
  })

  it('débloquée : prise possible, prérequis terminés, déblocage dans l’historique', async () => {
    renderApp(WEB)
    await title('Brancher le front sur la session Nitro')
    expect(meta()).toHaveTextContent(/^Prête/)
    expect(region('Prendre depuis Claude Code')).toBeInTheDocument()
    expect(region('Prérequis')).toHaveTextContent('1/1 terminé')
    expect(region('Prérequis')).toHaveTextContent('Tous les prérequis sont terminés.')
    expect(history()[0]).toBe('Débloquée : prérequis terminés')
  })

  it('modifier une mission validée : bandeau « Validation retirée », Rejeter bloqué par une dépendante', async () => {
    const services = createTestServices()
    // Une mission du lot dépend de la mission web : la rejeter laisserait la dépendante orpheline.
    await services.missions.create(
      authBatchMission('Recette du parcours de connexion', ['auth-session-web']),
    )
    renderApp(WEB, { services })
    await title('Brancher le front sur la session Nitro')
    expect(screen.queryByText('Validation retirée après modification.')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }))
    const dialog = screen.getByRole('dialog', { name: 'Modifier la mission' })
    await userEvent.type(within(dialog).getByLabelText('Titre'), ' (cookie)')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))

    await title('Brancher le front sur la session Nitro (cookie)')
    expect(meta()).toHaveTextContent(/^À valider/)
    const banner = screen.getByText('Validation retirée après modification.').parentElement
    expect(banner).toHaveTextContent(
      'Brice a modifié cette mission validée le 23 nov. à 11:12 : elle est de nouveau à valider.',
    )
    expect(screen.queryByText('Validation requise.')).not.toBeInTheDocument()
    expect(history()[0]).toBe('Modifiée par Brice · titre (validation retirée)')

    const reject = await screen.findByRole('button', {
      name: 'Rejeter…',
      description: /Impossible de rejeter : .+ en dépend\./,
    })
    expect(reject).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(reject)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    // Revalidée : le bandeau disparaît.
    await userEvent.click(screen.getByRole('button', { name: 'Valider la mission' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
    expect(screen.queryByText('Validation retirée après modification.')).not.toBeInTheDocument()
  })
})

describe('Mission : en cours (maquette 37)', () => {
  it('réservation échue (horloge après l’échéance) : annoncée comme telle, plus « dans 0 min »', async () => {
    const services = createTestServices()
    // Échéance de la fixture : dans 29 min ; 40 min plus tard, aucun balayage n'a encore eu lieu.
    const later = new Date(Date.parse(DEMO_NOW) + 40 * 60 * 1000)
    renderApp(IN_PROGRESS, { services: { ...services, clock: { now: () => later } } })
    await title('Précharger TT Chocolates et passer en font-display: swap')
    const hold = region('Prise en charge')
    expect(hold).toHaveTextContent(
      'Réservation échue (sera libérée à la prochaine prise) : la mission redeviendra prête.',
    )
    expect(hold).not.toHaveTextContent('dans 0 min')
  })

  it('prise en charge, résultat attendu et historique fusionné', async () => {
    renderApp(IN_PROGRESS)
    await title('Précharger TT Chocolates et passer en font-display: swap')
    expect(meta()).toHaveTextContent(/^En cours/)
    expect(headerButtons()).toEqual(['Libérer'])
    expect(currentStep()).toHaveTextContent('En cours (étape actuelle)web-2 · 18 min')

    const hold = region('Prise en charge')
    expect(hold).toHaveTextContent('web-2Camille · allovoisins/front')
    expect(hold).toHaveTextContent('Réservée depuis 18 min, dernière activité il y a 1 min.')
    expect(hold).toHaveTextContent(
      'La réservation est relâchée automatiquement après 30 min sans activité (dans 29 min) : la mission redevient alors prête.',
    )
    expect(region('Résultat')).not.toHaveClass('resultDone')
    expect(region('Résultat')).toHaveTextContent(
      'En cours de traitement par web-2. La session enregistrera ici son résumé, ses livrables et ses mesures avec mission_complete, ou une raison d’abandon avec mission_drop.',
    )
    expect(
      screen.queryByRole('region', { name: 'Prendre depuis Claude Code' }),
    ).not.toBeInTheDocument()
    expect(history()[0]).toBe('Prise par web-2 · code vérifié à jour')
  })

  it('Libérer, après confirmation, rend la mission prête', async () => {
    renderApp(IN_PROGRESS)
    await title('Précharger TT Chocolates et passer en font-display: swap')
    await userEvent.click(within(region('Prise en charge')).getByRole('button'))
    const dialog = screen.getByRole('alertdialog', { name: 'Libérer la mission ?' })
    expect(dialog).toHaveTextContent('web-2 (Camille) perd sa réservation')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Libérer la mission' }))

    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
    expect(screen.queryByRole('region', { name: 'Prise en charge' })).not.toBeInTheDocument()
    expect(region('Prendre depuis Claude Code')).toBeInTheDocument()
    expect(history()[0]).toBe('Libérée par Brice')
  })
})

describe('Mission : code modifié (maquette 36)', () => {
  it('bandeau de fraîcheur et état de chaque fichier', async () => {
    renderApp(STALE)
    await title('Découper le chunk vendor (lodash, dayjs)')
    const banner = screen.getByRole('alert')
    expect(banner).toHaveTextContent(
      'Le code a changé depuis la création. 2 des 3 fichiers cités ont été modifiés après a41c9e2. La session qui prendra la mission revérifiera le constat avant d’agir.',
    )
    expect(banner).toHaveTextContent('Dernier contrôle : web-2, il y a 2 h.')

    const rows = within(region('Code d’origine'))
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(rows).toEqual([
      'nuxt.config.tsinchangé',
      'app/utils/dates.tsmodifié',
      'app/utils/collections.tsmodifié',
    ])
    expect(history().slice(0, 2)).toEqual([
      'Libérée par web-2',
      'Prise par web-2 · 2 fichiers modifiés',
    ])
  })
})

describe('Mission : terminée (maquette 38)', () => {
  it('résultat avec mesures avant → après, livrable et auteur', async () => {
    renderApp(DONE)
    await title('Servir les visuels de la home en AVIF')
    expect(meta()).toHaveTextContent(/^Terminée/)
    expect(meta()).toHaveTextContent('archivée le 23 nov.')
    expect(headerButtons()).toEqual(['Rouvrir'])
    expect(currentStep()).toHaveTextContent('Terminée (étape actuelle)résultat enregistré')

    const result = region('Résultat')
    expect(result).toHaveClass('resultDone')
    expect(result).toHaveTextContent('Visuels servis en AVIF par @nuxt/image')
    const metrics = within(result)
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(metrics).toEqual([
      'Poids des images1,9 Mo → 0,46 Mo',
      'LCP mobile3,8 s → 3,4 s',
      'LivrablePR !4812',
    ])
    expect(result).toHaveTextContent(
      'Terminée par web-2 (Camille) le 23 nov. à 08:12 · critères d’acceptation déclarés remplis',
    )
    expect(
      screen.queryByRole('region', { name: 'Prendre depuis Claude Code' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Prise en charge' })).not.toBeInTheDocument()
    expect(history()[0]).toBe('Terminée par web-2 · PR !4812')
  })

  it('Proposer comme contexte préremplit l’éditeur', async () => {
    renderApp(DONE)
    await title('Servir les visuels de la home en AVIF')
    const link = screen.getByRole('link', { name: 'Proposer comme contexte' })
    const href = link.getAttribute('href') ?? ''
    expect(href.startsWith('/contexts/new?')).toBe(true)
    const params = new URLSearchParams(href.slice(href.indexOf('?')))
    expect(params.get('title')).toBe('Servir les visuels de la home en AVIF')
    expect(params.get('description')).toBe('Les visuels de la home pèsent 1,9 Mo en JPEG')
    expect(params.get('content')).toContain('| Poids des images | 1,9 Mo | 0,46 Mo |')
    expect(params.get('content')).toContain('- PR !4812')
    expect(params.get('content')).toContain('Issu de la mission perf-images-avif')
  })

  it('Rouvrir relance un cycle', async () => {
    renderApp(DONE)
    await title('Servir les visuels de la home en AVIF')
    await userEvent.click(screen.getByRole('button', { name: 'Rouvrir' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
    expect(history()[0]).toBe('Rouverte par Brice')
    expect(region('Résultat')).toHaveTextContent('Pas encore de résultat.')
  })
})

describe('Mission : abandonnée', () => {
  it('raison d’abandon et Rouvrir', async () => {
    renderApp(DROPPED)
    await title('Désactiver le prefetch des liens du menu')
    expect(meta()).toHaveTextContent(/^Abandonnée/)
    expect(headerButtons()).toEqual(['Rouvrir'])
    expect(region('Résultat')).toHaveTextContent(
      'Abandonnée par Brice le 23 nov. à 07:12. Raison :Doublon : le prefetch du menu est déjà désactivé par la PR !4790.',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Rouvrir' }))
    await waitFor(() => {
      expect(meta()).toHaveTextContent(/^Prête/)
    })
  })
})

describe('Mission : états', () => {
  it('slug inconnu : mission introuvable avec retour à la file', async () => {
    renderApp('/missions/inconnue')
    expect(await screen.findByRole('heading', { name: 'Mission introuvable' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Retour à la file' })).toHaveAttribute(
      'href',
      '/missions',
    )
    expect(screen.getByText('404 · inconnue')).toBeInTheDocument()
  })

  it('chargement', async () => {
    renderApp(READY, { mode: 'loading' })
    expect(await screen.findByLabelText('Chargement de la mission')).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('erreur de chargement', async () => {
    renderApp(READY, { mode: 'error' })
    expect(await screen.findByText('Impossible de charger la mission')).toBeInTheDocument()
  })
})

describe('Mission : temps réel', () => {
  it('affiche « En direct » dans l’en-tête, puis l’interruption du flux', async () => {
    const services = createTestServices()
    renderApp('/missions/auth-session-ios', { services })
    await title('Passer l’app iOS au cookie de session')
    const header = screen.getByRole('heading', { level: 1 }).closest('header')
    if (header === null) throw new Error('en-tête absent')
    expect(within(header).getByRole('status')).toHaveTextContent('En direct')

    act(() => {
      services.live.setConnected(false)
    })
    expect(within(header).getByRole('status')).toHaveTextContent('Temps réel interrompu')
  })

  it('un événement missions relit le statut et les prérequis sans rechargement', async () => {
    const services = createTestServices()
    renderApp('/missions/auth-session-ios', { services })
    await title('Passer l’app iOS au cookie de session')
    const prerequisites = region('Prérequis')
    expect(prerequisites).toHaveTextContent('1/2 terminé')
    expect(meta()).toHaveTextContent('En attente')

    await act(async () => {
      await finishAsSession(services, 'auth-endpoint-session')
      services.live.emit({ kind: 'changed', domains: ['missions'] })
    })

    await waitFor(() => {
      expect(region('Prérequis')).toHaveTextContent('2/2 terminés')
    })
    expect(meta()).toHaveTextContent('Prête')
    expect(meta()).not.toHaveTextContent('En attente')
  })
})
