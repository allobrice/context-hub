import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AUTH_BATCH_ID, LCP_PROMPT } from '@mnemo/domain/fixtures/missions.ts'

import { completeAsSession, finishAsSession, takeAsSession } from '../../../test/missionSession.ts'
import { createTestServices, renderApp } from '../../../test/renderApp.tsx'

const URL = '/workspaces/migration-auth'

/** Services avec un polling court : l'ajout incrémental se teste sans attendre 3 s. */
function liveServices() {
  return createTestServices('normal', { mcpUrl: null, workspacePollMs: 30 })
}

async function journal() {
  return screen.findByRole('list', {
    name: 'Entrées du journal, de la plus récente à la plus ancienne',
  })
}

function seqs(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole('listitem')
    .map((item) => /^#\d+/.exec(item.textContent)?.[0] ?? '')
}

describe('Workspace : détail (maquette 26)', () => {
  it('en-tête, journal, participants, claims et contextes liés', async () => {
    renderApp(URL)
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Migration de l’auth vers les sessions Nitro',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('3 sessions actives sur 4 · 2 zones réservées · créé par Brice il y a 2 h'),
    ).toBeInTheDocument()

    const list = await journal()
    expect(seqs(list).slice(0, 7)).toEqual(['#48', '#47', '#46', '#45', '#44', '#43', '#42'])
    const blocked = within(list).getAllByRole('listitem')[0]
    expect(blocked).toHaveTextContent('Systèmemnemohook PreToolUseil y a 40 s')
    const redacted = within(list).getAllByRole('listitem')[6]
    expect(redacted).toHaveTextContent('[1 secret masqué par le scan]')

    expect(screen.getByRole('button', { name: 'Tout 48' })).toHaveAttribute('aria-pressed', 'true')
    expect(
      screen.getByRole('button', { name: 'Charger les entrées précédentes (#1–#28)' }),
    ).toBeInTheDocument()

    const participants = screen.getByRole('region', { name: 'Participants' })
    expect(participants).toHaveTextContent('3 actives / 4')
    expect(participants).toHaveTextContent('inactif · 25 min')
    const claims = screen.getByRole('region', { name: 'Zones réservées (claims)' })
    expect(
      within(claims)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('apps/web/src/auth/**'),
      expect.stringContaining('server/api/auth/**'),
    ])
    expect(within(claims).getByText('expire dans 4 min')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Conventions Nuxt 4/ })).toHaveAttribute(
      'href',
      '/contexts/ctx-nuxt-conventions',
    )
    expect(screen.getByText('/mnemo:join migration-auth')).toBeInTheDocument()
  })

  it('filtre par type : Décisions ne montre que les décisions chargées', async () => {
    renderApp(URL)
    const list = await journal()
    await userEvent.click(screen.getByRole('button', { name: /^Décisions/ }))
    expect(seqs(list)).toEqual(['#47'])
    expect(screen.getByRole('link', { name: 'Proposer comme contexte' })).toHaveAttribute(
      'href',
      expect.stringContaining('/contexts/new?title=Le+cookie+de+session'),
    )
  })

  it('charge les entrées précédentes sans dupliquer', async () => {
    renderApp(URL)
    const list = await journal()
    await userEvent.click(screen.getByRole('button', { name: /Charger les entrées précédentes/ }))
    await waitFor(() => {
      expect(seqs(list)).toHaveLength(40)
    })
    expect(new Set(seqs(list)).size).toBe(40)
  })
})

describe('Workspace : en direct', () => {
  it('flux coupé : ajoute les nouvelles entrées par polling `since`, sans recharger le journal', async () => {
    const services = liveServices()
    services.live.setConnected(false)
    const readEntries = vi.spyOn(services.workspaces, 'readEntries')
    renderApp(URL, { services })
    await journal()
    expect(await screen.findByText(/En direct · mis à jour il y a/)).toBeInTheDocument()

    // Une autre session écrit pendant que la page est ouverte.
    await services.workspaces.postEntry('migration-auth', {
      kind: 'decision',
      body: 'Refresh silencieux côté client.',
    })
    expect(await screen.findByText('Refresh silencieux côté client.')).toBeInTheDocument()
    expect(seqs(await journal())[0]).toBe('#49')

    // Une seule lecture « before » (la première page) ; ensuite uniquement des lectures `since`.
    const pages = readEntries.mock.calls.map(([, query]) =>
      'before' in query ? 'before' : 'since',
    )
    expect(pages.filter((kind) => kind === 'before')).toEqual(['before'])
    expect(pages.filter((kind) => kind === 'since').length).toBeGreaterThan(0)
  })

  it('flux ouvert : un événement journal charge la fin sans attendre le polling', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    const readEntries = vi.spyOn(services.workspaces, 'readEntries')
    renderApp(URL, { services })
    await journal()
    await userEvent.click(
      screen.getByRole('button', { name: 'Charger les entrées précédentes (#1–#28)' }),
    )
    await waitFor(() => {
      expect(seqs(screen.getByRole('list', { name: /Entrées du journal/ }))).toContain('#28')
    })

    await services.workspaces.postEntry('migration-auth', {
      kind: 'decision',
      body: 'Événement poussé par le serveur.',
    })
    expect(screen.queryByText('Événement poussé par le serveur.')).not.toBeInTheDocument()
    services.live.emit({ kind: 'changed', domains: ['journal'] })
    expect(await screen.findByText('Événement poussé par le serveur.')).toBeInTheDocument()

    // Les entrées anciennes déjà chargées restent affichées ; la première page n'est lue qu'une fois.
    const list = await journal()
    expect(seqs(list)[0]).toBe('#49')
    expect(seqs(list)).toContain('#28')
    const befores = readEntries.mock.calls.filter(([, query]) => 'before' in query)
    expect(befores).toHaveLength(2)
  })

  it('flux ouvert : après plus de 100 nouvelles entrées, un événement journal lit toute la fin', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    renderApp(URL, { services })
    await journal()

    // Un écart de plus d'une page `since` (100) : la fin se lit en plusieurs pages.
    for (let index = 1; index <= 105; index += 1) {
      await services.workspaces.postEntry('migration-auth', {
        kind: 'note',
        body: `Note distante ${index}.`,
      })
    }
    services.live.emit({ kind: 'changed', domains: ['journal'] })
    expect(await screen.findByText('Note distante 105.')).toBeInTheDocument()
    expect(seqs(await journal())[0]).toBe(`#${String(48 + 105)}`)
  })

  it('flux ouvert : un événement journal et workspaces ne relit le détail qu’une fois', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    const get = vi.spyOn(services.workspaces, 'get')
    renderApp(URL, { services })
    await journal()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const before = get.mock.calls.length

    await services.workspaces.postEntry('migration-auth', {
      kind: 'note',
      body: 'Une seule relecture du détail.',
    })
    // Le trigger émet les deux domaines : `workspaces` invalide déjà le détail.
    services.live.emit({ kind: 'changed', domains: ['journal', 'workspaces'] })
    expect(await screen.findByText('Une seule relecture du détail.')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(get.mock.calls.length - before).toBe(1)
  })

  it('flux ouvert : une réponse (journal seul) relit le détail, une note ordinaire non', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    const get = vi.spyOn(services.workspaces, 'get')
    renderApp(URL, { services })
    await journal()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const before = get.mock.calls.length

    await services.workspaces.postEntry('migration-auth', { kind: 'note', body: 'Note ordinaire.' })
    services.live.emit({ kind: 'changed', domains: ['journal'] })
    expect(await screen.findByText('Note ordinaire.')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(get.mock.calls.length).toBe(before)

    // Une session répond à #46 : seul `journal` est émis, la question ouverte doit disparaître.
    await services.workspaces.postEntry('migration-auth', {
      kind: 'decision',
      body: 'Réponse venue d’une session.',
      replyTo: 46,
    })
    services.live.emit({ kind: 'changed', domains: ['journal'] })
    expect(await screen.findByText('Réponse venue d’une session.')).toBeInTheDocument()
    await waitFor(() => {
      expect(get.mock.calls.length).toBe(before + 1)
    })
    expect((await services.workspaces.get('migration-auth')).openQuestions).toEqual([])
  })

  it('flux coupé : une nouvelle entrée lue par polling relit le détail', async () => {
    const services = liveServices()
    services.live.setConnected(false)
    const get = vi.spyOn(services.workspaces, 'get')
    renderApp(URL, { services })
    await journal()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const before = get.mock.calls.length

    await services.workspaces.postEntry('migration-auth', {
      kind: 'note',
      body: 'Entrée lue par polling.',
    })
    expect(await screen.findByText('Entrée lue par polling.')).toBeInTheDocument()
    await waitFor(() => {
      expect(get.mock.calls.length).toBeGreaterThan(before)
    })
  })

  it('flux ouvert : un écart au-delà du plafond de pages est rattrapé sans autre événement', async () => {
    // Pages de 3 entrées, 2 pages par passage : 15 entrées demandent trois passages.
    const services = createTestServices('normal', {
      mcpUrl: null,
      workspacePollMs: 60_000,
      journalPageSize: 3,
      journalMaxPages: 2,
    })
    renderApp(URL, { services })
    await journal()

    for (let index = 1; index <= 15; index += 1) {
      await services.workspaces.postEntry('migration-auth', {
        kind: 'note',
        body: `Note distante ${index}.`,
      })
    }
    services.live.emit({ kind: 'changed', domains: ['journal'] })
    expect(await screen.findByText('Note distante 15.')).toBeInTheDocument()
    expect(seqs(await journal())[0]).toBe(`#${String(48 + 15)}`)
  })

  it('indicateur : « En direct » sans âge flux ouvert, « mis à jour il y a » flux coupé', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    renderApp(URL, { services })
    await journal()
    const status = await screen.findByText('En direct')
    expect(status).toHaveAttribute('role', 'status')
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    expect(screen.getByText('En direct')).toBeInTheDocument()
    expect(screen.queryByText(/mis à jour il y a/)).not.toBeInTheDocument()

    act(() => {
      services.live.setConnected(false)
    })
    expect(await screen.findByText(/En direct · mis à jour il y a \d+ s/)).toBeInTheDocument()
  })

  it('flux coupé puis rétabli : le polling reprend puis s’arrête', async () => {
    const services = liveServices()
    const readEntries = vi.spyOn(services.workspaces, 'readEntries')
    renderApp(URL, { services })
    await journal()
    const sinceCalls = () => readEntries.mock.calls.filter(([, query]) => 'since' in query).length
    await new Promise((resolve) => setTimeout(resolve, 120))
    // Une seule lecture initiale du `tail` ; aucun polling tant que le flux est ouvert.
    const initial = sinceCalls()
    expect(initial).toBeLessThanOrEqual(1)

    act(() => {
      services.live.setConnected(false)
    })
    await waitFor(() => {
      expect(sinceCalls()).toBeGreaterThan(initial + 1)
    })

    act(() => {
      services.live.setConnected(true)
    })
    // Attend que le compte se stabilise (deux relevés égaux à 100 ms, plus de trois intervalles
    // de polling), au lieu d'un délai fixe : une machine chargée ne fait que retarder l'arrêt.
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    let settled = -1
    while (sinceCalls() !== settled) {
      settled = sinceCalls()
      await wait(100)
    }
    // Arrêté : aucune lecture de plus pendant l'équivalent de dix intervalles.
    await wait(300)
    expect(sinceCalls()).toBe(settled)
  })

  it('mission rattachée : son cycle de vie arrive au journal, auteur mnemo · mission', async () => {
    const services = liveServices()
    renderApp(URL, { services })
    await journal()

    await services.missions.create({
      title: 'Passer l’app Android au cookie de session',
      summary: 'L’app Android garde le cookie av_session',
      prompt: LCP_PROMPT,
      priority: 'P1',
      tags: ['auth'],
      scope: { kind: 'team', team: 'allovoisins' },
      origin: { label: 'Migration auth · sessions Nitro', batchId: AUTH_BATCH_ID },
      codeRef: { repo: 'allovoisins/android', commit: 'c7d2f10', files: [] },
      linkedContextIds: [],
      dependsOn: ['auth-endpoint-session'],
      workspace: 'migration-auth',
    })
    // Flux ouvert : pas de polling, l'entrée arrive par l'événement que le trigger émettrait.
    services.live.emit({ kind: 'changed', domains: ['missions', 'journal'] })
    const body = await screen.findByText(
      'Mission « Passer l’app Android au cookie de session » créée (prête)',
    )
    const entry = body.closest('li')
    expect(entry).toHaveTextContent(/^#49Systèmemnemomission/)
    expect(seqs(await journal())[0]).toBe('#49')
  })

  it('orchestration : prise, fin puis déblocage arrivent au journal dans l’ordre, sans doublon ni rechargement', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    const readEntries = vi.spyOn(services.workspaces, 'readEntries')
    renderApp(URL, { services })
    await journal()
    const system = () =>
      within(screen.getByRole('list', { name: /Entrées du journal/ }))
        .getAllByRole('listitem')
        .slice(0, 6)
        .map((item) => item.textContent)

    // Une session prend la mission du front, puis l'événement du trigger arrive.
    const token = await takeAsSession(services, 'auth-session-web', 'web-live')
    services.live.emit({ kind: 'changed', domains: ['missions', 'journal'] })
    expect(
      await screen.findByText(
        'Mission « Brancher le front sur la session Nitro » prise par web-live',
      ),
    ).toBeInTheDocument()
    expect(seqs(await journal()).slice(0, 2)).toEqual(['#49', '#48'])

    // Elle la termine : une seule entrée de plus, la précédente n'est pas dupliquée.
    await completeAsSession(services, 'auth-session-web', token, 'Front branché')
    services.live.emit({ kind: 'changed', domains: ['missions', 'journal'] })
    expect(
      await screen.findByText(
        /^Mission « Brancher le front sur la session Nitro » terminée par web-live/,
      ),
    ).toBeInTheDocument()
    expect(seqs(await journal()).slice(0, 3)).toEqual(['#50', '#49', '#48'])

    // Fin d'un prérequis : libération, prise, fin et déblocage de la mission iOS en un seul événement.
    await finishAsSession(services, 'auth-endpoint-session')
    services.live.emit({ kind: 'changed', domains: ['missions', 'journal'] })
    expect(
      await screen.findByText('Mission « Passer l’app iOS au cookie de session » débloquée', {
        exact: false,
      }),
    ).toBeInTheDocument()

    const list = await journal()
    const numbers = seqs(list)
    expect(numbers.slice(0, 7)).toEqual(['#54', '#53', '#52', '#51', '#50', '#49', '#48'])
    expect(new Set(numbers).size).toBe(numbers.length)
    const recent = system()
    expect(recent[0]).toMatch(/^#54Systèmemnemomission.*iOS.*débloquée/)
    expect(recent[1]).toMatch(/^#53.*Implémenter POST \/auth\/session.*terminée par test-live/)
    expect(recent[2]).toMatch(/^#52.*Implémenter POST \/auth\/session.*prise par test-live/)
    expect(recent[3]).toMatch(/^#51.*Implémenter POST \/auth\/session.*libérée/)

    // Jamais de relecture de la première page : uniquement le `tail` incrémental.
    expect(readEntries.mock.calls.filter(([, query]) => 'before' in query)).toHaveLength(1)
  })

  it('claims et participants : une libération et une fermeture venues d’ailleurs mettent l’aside à jour', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    renderApp(URL, { services })
    await journal()
    const claims = screen.getByRole('region', { name: 'Zones réservées (claims)' })
    const participants = screen.getByRole('region', { name: 'Participants' })
    expect(claims).toHaveTextContent('apps/web/src/auth/**')
    expect(participants).toHaveTextContent('3 actives / 4')

    // Une autre personne libère un claim : le trigger émet `workspaces` et `journal`.
    const detail = await services.workspaces.get('migration-auth')
    const released = detail.claims.find((claim) => claim.area === 'apps/web/src/auth/**')
    if (released === undefined) throw new Error('claim attendu')
    await services.workspaces.forceReleaseClaim('migration-auth', released.id)
    services.live.emit({ kind: 'changed', domains: ['workspaces', 'journal'] })
    await waitFor(() => {
      expect(claims).not.toHaveTextContent('apps/web/src/auth/**')
    })
    expect(claims).toHaveTextContent('server/api/auth/**')

    // Fermeture ailleurs : claims libérés, sessions déconnectées, composer retiré.
    await services.workspaces.close('migration-auth')
    services.live.emit({ kind: 'changed', domains: ['workspaces', 'journal'] })
    expect(await screen.findByText(/lecture seule\. Claims libérés/)).toBeInTheDocument()
    expect(screen.getByText('Aucune zone réservée.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Participants' })).toHaveTextContent('déconnecté')
    expect(screen.queryByRole('form', { name: 'Publier dans le journal' })).not.toBeInTheDocument()
  })

  it('composer : publie comme brice · ui, le secret est masqué par le serveur', async () => {
    renderApp(URL)
    await journal()
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Message' }),
      'Clé de test sk_live_51HxAbCdEfGh123',
    )
    expect(screen.getByText(/Un secret a été détecté/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'question')
    await userEvent.click(screen.getByRole('button', { name: 'Publier' }))
    const entry = (await screen.findByText(/Clé de test \[secret masqué\]/)).closest('li')
    expect(entry).toHaveTextContent('#49QuestionuiBrice')
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  })

  it('libération forcée d’un claim, après confirmation', async () => {
    renderApp(URL)
    await journal()
    await userEvent.click(
      screen.getByRole('button', { name: 'Libérer de force le claim apps/web/src/auth/**' }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Libérer de force ce claim ?' })
    expect(dialog).toHaveTextContent('réservée par la session web-1 (Brice)')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Libérer' }))
    const claims = screen.getByRole('region', { name: 'Zones réservées (claims)' })
    await waitFor(() => {
      expect(claims).not.toHaveTextContent('apps/web/src/auth/**')
    })
    expect(
      await screen.findByText(/Brice a libéré de force apps\/web\/src\/auth\/\*\*/),
    ).toBeInTheDocument()
  })

  it('fermer le workspace, après confirmation : lecture seule', async () => {
    renderApp(URL)
    await journal()
    await userEvent.click(screen.getByRole('button', { name: 'Fermer le workspace' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Fermer le workspace ?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Fermer le workspace' }))
    expect(await screen.findByText(/lecture seule\. Claims libérés/)).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Publier dans le journal' })).not.toBeInTheDocument()
  })
})

describe('Workspace : suppression d’un workspace fermé', () => {
  const CLOSED_URL = '/workspaces/upgrade-node-24'

  it('un workspace ouvert ne propose pas la suppression', async () => {
    renderApp(URL)
    await journal()
    expect(screen.queryByRole('button', { name: 'Supprimer le workspace' })).not.toBeInTheDocument()
  })

  it('confirmation en retapant le slug, puis retour à la liste sans le workspace', async () => {
    const { router, services } = renderApp(CLOSED_URL)
    await userEvent.click(await screen.findByRole('button', { name: 'Supprimer le workspace' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le workspace ?' })
    const confirm = within(dialog).getByRole('button', { name: 'Supprimer le workspace' })
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText(/Retapez/), 'upgrade-node')
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText(/Retapez/), '-24')
    expect(confirm).toBeEnabled()
    await userEvent.click(confirm)

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/workspaces')
    })
    expect((await services.workspaces.list('all')).counts).toEqual({ open: 4, closed: 0, all: 4 })
  })

  it('annuler ne supprime rien et efface la saisie', async () => {
    const { services } = renderApp(CLOSED_URL)
    await userEvent.click(await screen.findByRole('button', { name: 'Supprimer le workspace' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le workspace ?' })
    await userEvent.type(within(dialog).getByLabelText(/Retapez/), 'upgrade-node-24')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }))
    expect((await services.workspaces.list('closed')).counts.closed).toBe(1)
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer le workspace' }))
    expect(within(await screen.findByRole('alertdialog')).getByLabelText(/Retapez/)).toHaveValue('')
  })

  it('refusé par le serveur (mission vivante rattachée) : l’erreur s’affiche dans le dialog', async () => {
    renderApp(`${URL}?mock=ws-closed`, { mode: 'ws-closed' })
    await userEvent.click(await screen.findByRole('button', { name: 'Supprimer le workspace' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer le workspace ?' })
    await userEvent.type(within(dialog).getByLabelText(/Retapez/), 'migration-auth')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer le workspace' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /mission à valider, prête ou en cours est encore rattachée/,
    )
  })
})

describe('Workspace : états (maquettes 28–30)', () => {
  it('fermé : bandeau, ni composer ni bloc Rejoindre, participants déconnectés, claims vides', async () => {
    renderApp(`${URL}?mock=ws-closed`, { mode: 'ws-closed' })
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Workspace fermé le .* par Brice : lecture seule\. Claims libérés, sessions déconnectées\./,
    )
    expect(screen.getByText('Fermé')).toBeInTheDocument()
    expect(screen.getByText(/48 entrées · 4 participants · ouvert pendant 2 h/)).toBeInTheDocument()
    await journal()
    expect(screen.queryByRole('form', { name: 'Publier dans le journal' })).not.toBeInTheDocument()
    expect(screen.queryByText('Rejoindre depuis Claude Code')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Fermer le workspace' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Participants' })).toHaveTextContent('déconnecté')
    expect(screen.getByText('Aucune zone réservée.')).toBeInTheDocument()
    expect(screen.getByText('Archivé')).toBeInTheDocument()
  })

  it('chargement : squelette', async () => {
    renderApp(URL, { mode: 'loading' })
    expect(await screen.findByLabelText('Chargement du workspace')).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('403 : accès refusé, retour à la liste', async () => {
    renderApp(`${URL}?mock=ws-forbidden`, { mode: 'ws-forbidden' })
    expect(
      await screen.findByRole('heading', { name: 'Accès refusé à ce workspace' }),
    ).toBeInTheDocument()
    expect(screen.getByText('403 · WORKSPACE_FORBIDDEN')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Retour aux workspaces' })).toHaveAttribute(
      'href',
      '/workspaces',
    )
  })

  it('slug inconnu : introuvable', async () => {
    renderApp('/workspaces/inconnu')
    expect(
      await screen.findByRole('heading', { name: 'Workspace introuvable' }),
    ).toBeInTheDocument()
  })
})
