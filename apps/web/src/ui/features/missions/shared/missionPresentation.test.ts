import { describe, expect, it } from 'vitest'

import { DEMO_NOW } from '@mnemo/domain/fixtures/now.ts'
import { MISSION_FIXTURES, fixturePrerequisites } from '@mnemo/domain/fixtures/missions.ts'
import {
  toMissionSummary,
  type Mission,
  type MissionEvent,
  type MissionEventActor,
} from '@mnemo/domain/missions/types.ts'
import { toMissionView } from '@mnemo/domain/missions/view.ts'

import { actorName } from '../detail/missionDetailPresentation.ts'
import {
  batchSegments,
  batchValidationReport,
  closedPrerequisites,
  codeRefState,
  shortCommit,
  deadlineLabel,
  DISPLAY_STATUS_LABELS,
  DISPLAY_STATUS_TONES,
  displayStatus,
  isCheckable,
  lifecycleSteps,
  missionRowVersion,
  statusSubline,
} from './missionPresentation.ts'

const NOW = new Date(DEMO_NOW)

/** Résolution des noms du détail (`actorName`), avec les noms renvoyés par le serveur. */
const nameOf = (actor: MissionEventActor) => actorName(actor, { brice: 'Brice' })

function fixture(slug: string) {
  const found = MISSION_FIXTURES.find(({ mission }) => mission.slug === slug)
  if (found === undefined) throw new Error(slug)
  return found
}

function summary(slug: string) {
  return toMissionSummary(toMissionView(fixture(slug).mission, []))
}

describe('file (maquette 31)', () => {
  it.each([
    ['perf-lcp-carrousel', 'en attente d’une session'],
    ['perf-precharger-polices', 'web-2 · réservée 18 min'],
    ['perf-decouper-chunk-vendor', 'à revérifier avant de prendre'],
    ['perf-hydratation-footer', 'portée équipe : validation requise'],
  ])('sous-ligne de %s : %s', (slug, expected) => {
    expect(statusSubline(summary(slug), NOW)).toBe(expected)
  })

  it('réservation échue mais pas encore balayée : « réservation échue », pas « réservée »', () => {
    const later = new Date(NOW.getTime() + 40 * 60 * 1000)
    expect(statusSubline(summary('perf-precharger-polices'), later)).toBe(
      'web-2 · réservation échue',
    )
  })

  it('échéance : « expire dans 13 j » tant qu’ouverte, date d’archivage ensuite', () => {
    expect(deadlineLabel(summary('perf-lcp-carrousel'), NOW)).toBe('expire dans 13 j')
    expect(deadlineLabel(summary('perf-images-avif'), NOW)).toMatch(/^archivée le 23 nov\.$/)
  })

  it('code d’origine : à jour avec le commit, ou N fichiers modifiés', () => {
    expect(codeRefState(summary('perf-lcp-carrousel'))).toEqual({
      tone: 'ok',
      label: 'À jour (a41c9e2)',
      title: 'Commit a41c9e2',
    })
    expect(codeRefState(summary('perf-decouper-chunk-vendor'))).toEqual({
      tone: 'warn',
      label: '2 fichiers modifiés',
      title: 'Commit a41c9e2',
    })
  })

  it('abrège un SHA comme git, laisse intacte une autre référence', () => {
    expect(shortCommit('83b896d1d8310f2f9c40392945b67cd857b84041')).toBe('83b896d')
    expect(shortCommit('a41c9e2')).toBe('a41c9e2')
    expect(shortCommit('release-2026-11')).toBe('release-2026-11')
  })

  it('code d’origine : un SHA complet est abrégé à 7 caractères, le complet reste disponible', () => {
    const fixture = summary('perf-lcp-carrousel')
    const full = '83b896d1d8310f2f9c40392945b67cd857b84041'
    expect(codeRefState({ ...fixture, codeRef: { ...fixture.codeRef, commit: full } })).toEqual({
      tone: 'ok',
      label: 'À jour (83b896d)',
      title: `Commit ${full}`,
    })
  })

  it('bloc « Origine » : segments dans l’ordre des maquettes, au pluriel', () => {
    expect(
      batchSegments({ draft: 1, ready: 2, in_progress: 1, done: 1, dropped: 1, expired: 0 }).map(
        (segment) => segment.label,
      ),
    ).toEqual(['1 terminée', '1 en cours', '2 prêtes', '1 à valider', '1 abandonnée'])
  })
})

describe('missions en attente (prérequis non terminés)', () => {
  function view(slug: string) {
    return toMissionSummary(toMissionView(fixture(slug).mission, fixturePrerequisites(slug)))
  }

  it('prête avec un prérequis en cours : « En attente », ton neutre', () => {
    const ios = view('auth-session-ios')
    expect(displayStatus(ios)).toBe('waiting')
    expect(DISPLAY_STATUS_LABELS[displayStatus(ios)]).toBe('En attente')
    expect(DISPLAY_STATUS_TONES[displayStatus(ios)]).toBe('neutral')
  })

  it('sous-ligne : seuls les prérequis non terminés, avec leur statut', () => {
    expect(statusSubline(view('auth-session-ios'), NOW)).toBe(
      'attend : auth-endpoint-session (en cours)',
    )
  })

  it('échéance suspendue tant qu’un prérequis vivant la retient, décomptée sinon', () => {
    const ios = view('auth-session-ios')
    expect(deadlineLabel(ios, NOW)).toBe('échéance suspendue')
    // Échéance dépassée : sans prérequis vivant, elle n'est plus retenue.
    const due = { ...ios, expiresAt: '2026-11-01T00:00:00.000Z' }
    expect(deadlineLabel(due, NOW)).toBe('échéance suspendue')
    const onlyDropped = {
      ...due,
      dependsOn: ios.dependsOn.map((prereq) =>
        prereq.status === 'in_progress' ? { ...prereq, status: 'dropped' as const } : prereq,
      ),
    }
    expect(deadlineLabel(onlyDropped, NOW)).toBe('échéance dépassée')
    expect(deadlineLabel(view('auth-session-web'), NOW)).toMatch(/^expire dans /)
  })

  it('prérequis expiré ou abandonné : « bloquée », il ne se terminera pas de lui-même', () => {
    const ios = view('auth-session-ios')
    const dependsOn = [
      ...ios.dependsOn,
      { slug: 'auth-vieux-contrat', title: 'Vieux contrat', status: 'expired' as const },
    ]
    expect(closedPrerequisites(dependsOn).map((prereq) => prereq.slug)).toEqual([
      'auth-vieux-contrat',
    ])
    expect(statusSubline({ ...ios, dependsOn }, NOW)).toBe('bloquée : auth-vieux-contrat (expirée)')
  })

  it('prérequis terminés (débloquée) ou mission non prête : le statut reste le sien', () => {
    expect(displayStatus(view('auth-session-web'))).toBe('ready')
    expect(statusSubline(view('auth-session-web'), NOW)).toBe('en attente d’une session')
    expect(displayStatus(view('auth-endpoint-session'))).toBe('in_progress')
  })

  it('bloc « Origine » : les missions en attente sont comptées à part des prêtes', () => {
    const counts = { draft: 0, ready: 2, in_progress: 1, done: 1, dropped: 0, expired: 0 }
    expect(batchSegments(counts, 1).map((segment) => [segment.status, segment.label])).toEqual([
      ['done', '1 terminée'],
      ['in_progress', '1 en cours'],
      ['ready', '1 prête'],
      ['waiting', '1 en attente'],
    ])
    expect(batchSegments({ ...counts, ready: 1 }, 1).map((segment) => segment.status)).toEqual([
      'done',
      'in_progress',
      'waiting',
    ])
  })
})

describe('frise du cycle de vie (maquettes 34–38)', () => {
  function steps(mission: Mission, slug = mission.slug) {
    return lifecycleSteps(mission, fixture(slug).events, NOW, nameOf).map((step) => [
      step.label,
      step.state,
      step.detail,
    ])
  }

  it('à valider : étape 1 courante', () => {
    const { mission } = fixture('perf-hydratation-footer')
    expect(steps(mission)).toEqual([
      ['À valider', 'current', 'écrite par perf-1'],
      ['Prête', 'upcoming', 'après validation'],
      ['En cours', 'upcoming', 'prise par 1 session'],
      ['Terminée', 'upcoming', 'puis archivée'],
    ])
  })

  it('en cours : deux étapes cochées, la troisième en accent avec la session', () => {
    const { mission } = fixture('perf-precharger-polices')
    expect(steps(mission)).toEqual([
      ['À valider', 'done', 'écrite par perf-1'],
      ['Prête', 'done', 'validée par Brice'],
      ['En cours', 'current', 'web-2 · 18 min'],
      ['Terminée', 'upcoming', 'puis archivée'],
    ])
  })

  it('terminée : étapes passées cochées, « Terminée » en accent', () => {
    const { mission } = fixture('perf-images-avif')
    expect(steps(mission).map(([, state]) => state)).toEqual(['done', 'done', 'done', 'current'])
    expect(steps(mission).at(-1)?.[2]).toBe('résultat enregistré')
  })

  it('terminée : « En cours » montre la durée prise → fin, quelle que soit l’horloge', () => {
    const { mission, events } = fixture('perf-images-avif')
    const takenDetail = (now: Date) =>
      lifecycleSteps(mission, events, now, nameOf).find((step) => step.label === 'En cours')?.detail
    // Prise il y a 5 h, terminée il y a 3 h : 2 h de traitement (et non 5 h jusqu'à maintenant).
    expect(takenDetail(NOW)).toBe('web-2 · 2 h')
    expect(takenDetail(new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000))).toBe('web-2 · 2 h')
  })

  it('prise par un humain : son nom, comme dans l’historique, jamais son identifiant', () => {
    const { mission, events } = fixture('perf-images-avif')
    const byHuman = events.map((event): MissionEvent =>
      event.type === 'taken' ? { ...event, actor: { userId: 'brice' } } : event,
    )
    expect(
      lifecycleSteps(mission, byHuman, NOW, nameOf).find((step) => step.label === 'En cours')
        ?.detail,
    ).toBe('Brice · 2 h')
  })
})

describe('missionRowVersion : version d’une ligne de file pour la mise en évidence', () => {
  const pending = toMissionSummary(
    toMissionView(fixture('auth-session-ios').mission, fixturePrerequisites('auth-session-ios')),
  )

  it('change quand seule l’attente des prérequis passe à faux (déblocage sans updatedAt)', () => {
    const unblocked = toMissionSummary(toMissionView(fixture('auth-session-ios').mission, []))
    expect(pending.waiting).toBe(true)
    expect(unblocked.waiting).toBe(false)
    expect(unblocked.updatedAt).toBe(pending.updatedAt)
    expect(missionRowVersion(unblocked)).not.toBe(missionRowVersion(pending))
  })

  it('est stable pour une mission inchangée', () => {
    expect(missionRowVersion(pending)).toBe(missionRowVersion({ ...pending }))
  })
})

describe('validation en lot (SPEC-UX §2)', () => {
  it('résume les validées, les conflits à revoir et les autres refus', () => {
    const refused = { slug: 'd', error: new Error('refus') }
    expect(batchValidationReport({ validated: [1, 2, 3], conflicts: ['a'], failed: [] })).toEqual({
      text: '3 validées, 1 a changé depuis : à revoir',
      tone: 'warn',
      toReview: ['a'],
    })
    expect(
      batchValidationReport({ validated: [1], conflicts: ['b', 'c'], failed: [refused] }),
    ).toEqual({
      text: '1 validée, 2 ont changé depuis : à revoir, 1 refusée',
      tone: 'warn',
      toReview: ['b', 'c', 'd'],
    })
    expect(batchValidationReport({ validated: [1, 2], conflicts: [], failed: [] })).toEqual({
      text: '2 validées',
      tone: 'ok',
      toReview: [],
    })
  })

  it('seules les missions à valider se cochent', () => {
    expect(isCheckable({ status: 'draft' })).toBe(true)
    expect(isCheckable({ status: 'ready' })).toBe(false)
  })
})
