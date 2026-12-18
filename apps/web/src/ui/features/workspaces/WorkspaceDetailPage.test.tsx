import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AUTH_BATCH_ID, LCP_PROMPT } from '@mnemo/domain/fixtures/missions.ts'
import { ENTRY_MAX_LENGTH } from '@mnemo/domain/workspaces/types.ts'

import { completeAsSession, finishAsSession, takeAsSession } from '../../../test/missionSession.ts'
import { createTestServices, renderApp } from '../../../test/renderApp.tsx'

const URL = '/workspaces/migration-auth'
/** Journal complet, entrées système comprises (`?system=1`). */
const URL_ALL = `${URL}?system=1`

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
    renderApp(URL_ALL)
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
    expect(blocked).toHaveTextContent(/^#48Systèmemnemo · hook PreToolUse.*il y a 40 s$/)
    const redacted = within(list).getAllByRole('listitem')[6]
    expect(redacted).toHaveTextContent('[1 secret masqué par le scan]')

    expect(screen.getByRole('radio', { name: /^Échanges · \d+$/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /^Afficher le système \(\d+\)$/ })).toBeChecked()
    expect(
      screen.getByRole('button', { name: 'Charger les entrées précédentes (#1–#28)' }),
    ).toBeInTheDocument()

    const participants = screen.getByRole('region', { name: 'Sessions' })
    expect(participants).toHaveTextContent('3 actives sur 4')
    expect(participants).toHaveTextContent('inactif · 25 min')
    const claims = screen.getByRole('region', { name: 'Zones réservées' })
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
    await userEvent.click(screen.getByRole('radio', { name: /^Décisions/ }))
    expect(seqs(list)).toEqual(['#47'])
    // Le texte complet et l'action se déplient au clic sur la ligne.
    const toggle = within(list).getByRole('button', { name: /^#47 Décision/ })
    expect(toggle).toHaveAccessibleDescription(/Le cookie de session/)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'Proposer comme contexte' })).toHaveAttribute(
      'href',
      expect.stringContaining('/contexts/new?title=Le+cookie+de+session'),
    )
  })

  it('charge les entrées précédentes sans dupliquer', async () => {
    renderApp(URL_ALL)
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
    expect(await screen.findByText(/mis à jour il y a/)).toBeInTheDocument()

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
    expect(await screen.findByText(/mis à jour il y a \d+ s/)).toBeInTheDocument()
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
    renderApp(URL_ALL, { services })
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
    expect(entry).toHaveTextContent(/^#49Systèmemnemo · mission/)
    expect(seqs(await journal())[0]).toBe('#49')
  })

  it('orchestration : prise, fin puis déblocage arrivent au journal dans l’ordre, sans doublon ni rechargement', async () => {
    const services = createTestServices('normal', { mcpUrl: null, workspacePollMs: 60_000 })
    const readEntries = vi.spyOn(services.workspaces, 'readEntries')
    renderApp(URL_ALL, { services })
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
    expect(recent[0]).toMatch(/^#54Systèmemnemo · mission.*iOS.*débloquée/)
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
    const claims = screen.getByRole('region', { name: 'Zones réservées' })
    const participants = screen.getByRole('region', { name: 'Sessions' })
    expect(claims).toHaveTextContent('apps/web/src/auth/**')
    expect(participants).toHaveTextContent('3 actives sur 4')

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
    expect(within(claims).getByText('Aucune.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Sessions' })).toHaveTextContent('déconnecté')
    expect(screen.queryByRole('form', { name: 'Publier dans le journal' })).not.toBeInTheDocument()
  })

  it('composer : publie comme brice · ui, le secret est masqué par le serveur', async () => {
    renderApp(URL)
    await journal()
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Message' }),
      'Clé de test sk_live_51HxAbCdEfGh123',
    )
    expect(
      screen.getByText('Un secret a été détecté : le serveur le masquera.'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Question' }))
    await userEvent.click(screen.getByRole('button', { name: 'Publier' }))
    const entry = (
      await within(await journal()).findByText(/Clé de test \[secret masqué\]/)
    ).closest('li')
    // Une question publiée est aussi ouverte en tête du workspace.
    expect(screen.getByRole('region', { name: 'Questions ouvertes' })).toHaveTextContent('#49')
    expect(entry).toHaveTextContent(/^#49Questionui · Brice/)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
    expect(screen.getByText('Question publiée (#49).')).toBeInTheDocument()
  })

  it('libération forcée d’un claim, après confirmation', async () => {
    renderApp(URL_ALL)
    await journal()
    await userEvent.click(
      screen.getByRole('button', { name: 'Libérer de force le claim apps/web/src/auth/**' }),
    )
    const dialog = await screen.findByRole('alertdialog', { name: 'Libérer de force ce claim ?' })
    expect(dialog).toHaveTextContent('réservée par la session web-1 (Brice)')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Libérer' }))
    const claims = screen.getByRole('region', { name: 'Zones réservées' })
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
    await userEvent.click(screen.getByRole('button', { name: 'Autres actions du workspace' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Fermer le workspace' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Fermer le workspace ?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Fermer le workspace' }))
    expect(await screen.findByText(/lecture seule\. Claims libérés/)).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Publier dans le journal' })).not.toBeInTheDocument()
    // Le menu qui avait ouvert le dialog a disparu : le focus va au bandeau « fermé ».
    await waitFor(() => {
      expect(
        screen.getByText(/lecture seule\. Claims libérés/).closest('[role="status"]'),
      ).toHaveFocus()
    })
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
    expect(
      screen.queryByRole('button', { name: 'Autres actions du workspace' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Sessions' })).toHaveTextContent('déconnecté')
    expect(
      within(screen.getByRole('region', { name: 'Zones réservées' })).getByText('Aucune.'),
    ).toBeInTheDocument()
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

describe('Workspace : questions ouvertes (refonte UX, maquette 04)', () => {
  const AVIS = '/workspaces/avis-clients'

  async function question25() {
    return screen.findByRole('article', { name: /^#25/ })
  }

  it('en tête : pastille d’ancienneté, lien vers les résolues, un champ par point', async () => {
    renderApp(AVIS)
    const section = await screen.findByRole('region', { name: 'Questions ouvertes' })
    expect(within(section).getByText('1 sans réponse depuis 6 j')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: '3 questions résolues' })).toBeVisible()
    const card = await question25()
    expect(card).toHaveTextContent('ReviewForm web (POST /profiles/{id}/reviews)')
    expect(within(card).getByText('src/ReviewForm.md')).toBeInTheDocument()
    for (const n of [1, 2, 3]) {
      expect(within(card).getByRole('textbox', { name: `Réponse au point ${n}` })).toBeVisible()
    }
    expect(within(card).getByText(/^Utilisateur non connecté/)).toBeInTheDocument()
  })

  it('« Publier comme Décision » : une décision en réponse à #25, points sans réponse omis', async () => {
    const services = createTestServices()
    renderApp(AVIS, { services })
    const card = await question25()
    await userEvent.type(
      within(card).getByRole('textbox', { name: 'Réponse au point 1' }),
      '401, le web masque le formulaire',
    )
    await userEvent.type(
      within(card).getByRole('textbox', { name: 'Réponse au point 3' }),
      'En caractères Unicode',
    )
    await userEvent.click(within(card).getByRole('button', { name: 'Publier comme Décision' }))

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Questions ouvertes' })).not.toBeInTheDocument()
    })
    const page = await services.workspaces.readEntries('avis-clients', { since: 28, limit: 10 })
    expect(page.entries).toEqual([
      expect.objectContaining({
        kind: 'decision',
        replyTo: 25,
        body: '1. 401, le web masque le formulaire\n3. En caractères Unicode',
      }),
    ])
    expect(
      screen.getByText('Réponse à la question #25 publiée comme décision.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Journal' })).toHaveFocus()
    expect(within(await journal()).getByText(/Réponse à #25/)).toBeInTheDocument()
  })

  it('détail relu avant la fin de la publication : le focus va quand même au journal', async () => {
    const services = createTestServices()
    const original = services.workspaces.postEntry.bind(services.workspaces)
    // La réponse est écrite, l'événement en direct relit le détail, puis seulement la publication
    // se termine : la question a déjà disparu quand `onAnswered` est appelé.
    services.workspaces.postEntry = async (slug, entry) => {
      const created = await original(slug, entry)
      act(() => {
        services.live.emit({ kind: 'changed', domains: ['questions'] })
      })
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: 'Questions ouvertes' })).not.toBeInTheDocument()
      })
      return created
    }
    renderApp(AVIS, { services })
    const card = await question25()
    await userEvent.type(
      within(card).getByRole('textbox', { name: 'Réponse au point 1' }),
      'Un 401',
    )
    await userEvent.click(within(card).getByRole('button', { name: 'Publier comme Décision' }))
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'Journal' })).toHaveFocus()
    })
  })

  it('Entrée dans un point passe au suivant, sans publier', async () => {
    const services = createTestServices()
    const post = vi.spyOn(services.workspaces, 'postEntry')
    renderApp('/workspaces/avis-clients', { services })
    const card = await question25()
    const first = within(card).getByRole('textbox', { name: 'Réponse au point 1' })
    expect(first).toHaveAccessibleDescription(/^Utilisateur non connecté/)
    await userEvent.type(first, '401{Enter}')
    expect(within(card).getByRole('textbox', { name: 'Réponse au point 2' })).toHaveFocus()
    await userEvent.click(within(card).getByRole('textbox', { name: 'Réponse au point 3' }))
    await userEvent.keyboard('{Enter}')
    expect(post).not.toHaveBeenCalled()
  })

  it('aucun point répondu : rien n’est publié, le premier champ reprend le focus', async () => {
    const services = createTestServices()
    const post = vi.spyOn(services.workspaces, 'postEntry')
    renderApp(AVIS, { services })
    const card = await question25()
    await userEvent.click(within(card).getByRole('button', { name: 'Publier comme Décision' }))
    expect(within(card).getByRole('alert')).toHaveTextContent(
      'Répondez à au moins un point avant de publier.',
    )
    expect(within(card).getByRole('textbox', { name: 'Réponse au point 1' })).toHaveFocus()
    expect(post).not.toHaveBeenCalled()
  })

  it('réponses assemblées trop longues : refusé avant envoi, le premier champ reprend le focus', async () => {
    const services = createTestServices()
    const post = vi.spyOn(services.workspaces, 'postEntry')
    renderApp(AVIS, { services })
    const card = await question25()
    // Chaque champ est borné à ENTRY_MAX_LENGTH ; deux champs pleins dépassent la limite une fois
    // assemblés.
    for (const n of [1, 2]) {
      await userEvent.click(
        within(card).getByRole('textbox', { name: `Réponse au point ${String(n)}` }),
      )
      await userEvent.paste('x'.repeat(ENTRY_MAX_LENGTH))
    }
    await userEvent.click(within(card).getByRole('button', { name: 'Publier comme Décision' }))
    expect(within(card).getByRole('alert')).toHaveTextContent(/^Réponse trop longue/)
    expect(within(card).getByRole('textbox', { name: 'Réponse au point 1' })).toHaveFocus()
    expect(post).not.toHaveBeenCalled()
  })

  it('« Marquer résolue sans répondre » : une note en réponse, après confirmation', async () => {
    const services = createTestServices()
    renderApp(AVIS, { services })
    const card = await question25()
    await userEvent.click(
      within(card).getByRole('button', { name: 'Marquer résolue sans répondre' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Marquer la question #25 résolue ?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Marquer résolue' }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Questions ouvertes' })).not.toBeInTheDocument()
    })
    const page = await services.workspaces.readEntries('avis-clients', { since: 28, limit: 10 })
    expect(page.entries).toEqual([
      expect.objectContaining({
        kind: 'note',
        replyTo: 25,
        body: 'Question marquée résolue, sans réponse.',
      }),
    ])
  })

  it('« Voir en haut » depuis le journal, et lien #question-25 : focus sur la question', async () => {
    renderApp(AVIS)
    const list = await journal()
    const row = within(list)
      .getByText(/^ReviewForm web/)
      .closest('li')
    if (row === null) throw new Error('ligne attendue')
    await userEvent.click(within(row).getByRole('button', { name: /Voir en haut/ }))
    expect(await question25()).toHaveFocus()
  })

  it('arrivée par l’ancre #question-25 (accueil) : focus sur la question', async () => {
    renderApp('/workspaces/avis-clients#question-25')
    await waitFor(async () => {
      expect(await question25()).toHaveFocus()
    })
  })

  it('« 3 questions résolues » : le journal ne montre que les questions résolues', async () => {
    renderApp(AVIS)
    await userEvent.click(await screen.findByRole('button', { name: '3 questions résolues' }))
    expect(screen.getByRole('radio', { name: 'Questions · 4' })).toBeChecked()
    // Première page : les 20 entrées les plus récentes (#3 est plus ancienne) ; #25 est ouverte.
    expect(seqs(await journal())).toEqual(['#18', '#11'])
    expect(screen.getByRole('heading', { level: 2, name: 'Journal' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Voir toutes les questions' }))
    expect(seqs(await journal())).toEqual(['#25', '#18', '#11'])
  })

  it('workspace fermé : questions en lecture seule, sans formulaire', async () => {
    renderApp(`${AVIS}?mock=ws-closed`, { mode: 'ws-closed' })
    const card = await question25()
    expect(within(card).getByText(/^Utilisateur non connecté/)).toBeInTheDocument()
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(card).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('Workspace : journal compact (refonte UX)', () => {
  it('système masqué par défaut ; l’écriture bloquée par le hook reste visible', async () => {
    const { location } = renderApp('/workspaces/avis-clients')
    const list = await journal()
    expect(seqs(list)).toEqual(['#25', '#23', '#18', '#14', '#11'])
    expect(screen.getByRole('radio', { name: 'Échanges · 7' })).toBeChecked()
    expect(screen.getByText(/20 entrées système masquées/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('checkbox', { name: 'Afficher le système (20)' }))
    expect(new URLSearchParams(location().search).get('system')).toBe('1')
    await waitFor(() => {
      expect(seqs(list)).toHaveLength(20)
    })
  })

  it('migration-auth : l’alerte de hook (#48) visible, les autres entrées système masquées', async () => {
    renderApp(URL)
    const list = await journal()
    const numbers = seqs(list)
    expect(numbers[0]).toBe('#48')
    expect(within(list).getAllByText('Système')).toHaveLength(1)
  })

  it('une réponse est signalée « Réponse à #N »', async () => {
    renderApp('/workspaces/avis-clients')
    const list = await journal()
    const row = within(list)
      .getByText(/GET en échec/)
      .closest('li')
    expect(row).toHaveTextContent('Réponse à #18')
  })
})

describe('Workspace : bandeau d’inactivité', () => {
  const INACTIVE = '/workspaces/perf-lcp-home'

  it('7 j sans activité : « Garder ouvert » masque le bandeau, aussi au retour', async () => {
    localStorage.clear()
    const first = renderApp(INACTIVE)
    const banner = await screen.findByRole('region', { name: 'Workspace inactif' })
    expect(banner).toHaveTextContent('Aucune activité depuis 8 jours. Le travail est fini ?')
    await userEvent.click(within(banner).getByRole('button', { name: 'Garder ouvert' }))
    expect(screen.queryByRole('region', { name: 'Workspace inactif' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Journal' })).toHaveFocus()
    first.unmount()

    renderApp(INACTIVE)
    await journal()
    expect(screen.queryByRole('region', { name: 'Workspace inactif' })).not.toBeInTheDocument()
    localStorage.clear()
  })

  it('« Fermer le workspace » du bandeau : la confirmation existante', async () => {
    localStorage.clear()
    renderApp(INACTIVE)
    const banner = await screen.findByRole('region', { name: 'Workspace inactif' })
    await userEvent.click(within(banner).getByRole('button', { name: 'Fermer le workspace' }))
    expect(
      await screen.findByRole('alertdialog', { name: 'Fermer le workspace ?' }),
    ).toBeInTheDocument()
  })

  it('workspace actif : pas de bandeau', async () => {
    renderApp(URL)
    await journal()
    expect(screen.queryByRole('region', { name: 'Workspace inactif' })).not.toBeInTheDocument()
  })
})

describe('Workspace : notifications Teams', () => {
  it('enregistre le webhook, envoie un test, puis le retire', async () => {
    renderApp(URL)
    const panel = await screen.findByRole('region', { name: 'Notifications' })
    const input = within(panel).getByLabelText('Webhook Teams')
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('data-lpignore', 'true')
    await userEvent.type(input, 'https://example.com/hook')
    await userEvent.click(within(panel).getByRole('button', { name: 'Enregistrer' }))
    expect(await within(panel).findByRole('alert')).toHaveTextContent(/URL refusée/)

    await userEvent.clear(input)
    await userEvent.type(input, 'https://prod-1.westeurope.logic.azure.com/workflows/x')
    await userEvent.click(within(panel).getByRole('button', { name: 'Enregistrer' }))
    expect(await within(panel).findByText('Teams : configuré')).toBeInTheDocument()
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: 'Envoyer un test' }))
    expect(await within(panel).findByRole('status')).toHaveTextContent(
      'Message de test envoyé dans le canal.',
    )

    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Retirer le webhook Teams ?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Retirer' }))
    expect(await within(panel).findByLabelText('Webhook Teams')).toHaveValue('')
  })

  it('workspace fermé : pas de panneau', async () => {
    renderApp('/workspaces/upgrade-node-24')
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('region', { name: 'Notifications' })).not.toBeInTheDocument()
  })
})
