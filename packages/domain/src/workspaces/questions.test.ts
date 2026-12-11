import { describe, expect, it } from 'vitest'

import {
  compareOpenQuestions,
  answeredSeqs,
  formatPointAnswers,
  openQuestions,
  reviewReply,
  splitQuestionPoints,
} from './questions.ts'
import type { EntryKind } from './types.ts'

const entry = (seq: number, kind: EntryKind, replyTo: number | null = null) => ({
  seq,
  kind,
  replyTo,
})

describe('openQuestions', () => {
  it('garde les questions sans réponse, la plus ancienne d’abord', () => {
    const entries = [
      entry(9, 'question'),
      entry(4, 'question'),
      entry(5, 'note', 4),
      entry(7, 'question'),
      entry(8, 'decision'),
    ]
    expect(openQuestions(entries, answeredSeqs(entries)).map(({ seq }) => seq)).toEqual([7, 9])
  })

  it('une réponse suffit, quel que soit son type', () => {
    const entries = [entry(1, 'question'), entry(2, 'decision', 1), entry(3, 'note', 1)]
    expect(openQuestions(entries, answeredSeqs(entries))).toEqual([])
  })

  it('ignore une réponse à un autre seq que la question', () => {
    const entries = [entry(1, 'question'), entry(2, 'note', 3)]
    expect(openQuestions(entries, answeredSeqs(entries)).map(({ seq }) => seq)).toEqual([1])
  })
})

describe('reviewReply', () => {
  it('sans replyTo : toujours permis', () => {
    expect(reviewReply('handoff', null, null)).toBeNull()
  })

  it('note ou décision vers une question : permis', () => {
    expect(reviewReply('decision', 25, { kind: 'question' })).toBeNull()
    expect(reviewReply('note', 25, { kind: 'question' })).toBeNull()
  })

  it('refuse replyTo sur une question, une passation ou un statut', () => {
    for (const kind of ['question', 'handoff', 'status'] as const) {
      expect(reviewReply(kind, 25, { kind: 'question' })).toBe('reply-not-allowed')
    }
  })

  it('refuse une entrée absente du workspace', () => {
    expect(reviewReply('decision', 99, null)).toBe('unknown-entry')
  })

  it('refuse une entrée qui n’est pas une question', () => {
    expect(reviewReply('decision', 23, { kind: 'decision' })).toBe('reply-not-a-question')
    expect(reviewReply('note', 2, { kind: 'system' })).toBe('reply-not-a-question')
  })
})

describe('splitQuestionPoints', () => {
  it('sans point numéroté : la question entière, un seul champ', () => {
    expect(splitQuestionPoints('  Les appels SSR passent-ils le cookie ?  ')).toEqual({
      intro: 'Les appels SSR passent-ils le cookie ?',
      points: [],
    })
  })

  it('points sur une seule ligne (cas #25)', () => {
    const body =
      'ReviewForm web : trois points restent ouverts malgré #23. 1) Non connecté : quel code (401 ?) ' +
      '2) Autres échecs du POST (réseau, 5xx) : quel rendu ? 3) Limite de 500 caractères : en octets ?'
    expect(splitQuestionPoints(body)).toEqual({
      intro: 'ReviewForm web : trois points restent ouverts malgré #23.',
      points: [
        { n: 1, text: 'Non connecté : quel code (401 ?)' },
        { n: 2, text: 'Autres échecs du POST (réseau, 5xx) : quel rendu ?' },
        { n: 3, text: 'Limite de 500 caractères : en octets ?' },
      ],
    })
  })

  it('points sur plusieurs lignes', () => {
    const body =
      'Trois questions :\n1. Le cookie ?\n   suite du point 1\n2. Le refresh ?\n3. La CSP ?'
    expect(splitQuestionPoints(body)).toEqual({
      intro: 'Trois questions :',
      points: [
        { n: 1, text: 'Le cookie ?\n   suite du point 1' },
        { n: 2, text: 'Le refresh ?' },
        { n: 3, text: 'La CSP ?' },
      ],
    })
  })

  it('numéros non consécutifs', () => {
    const { points } = splitQuestionPoints('1) a\n2) b\n4) d')
    expect(points.map(({ n }) => n)).toEqual([1, 2, 4])
  })

  it('ignore un numéro qui ne suit pas l’ordre ou change de délimiteur', () => {
    const { points } = splitQuestionPoints('1. a, voir étape 1) ici 2. b 2. bis 3) c 3. c')
    expect(points).toEqual([
      { n: 1, text: 'a, voir étape 1) ici' },
      { n: 2, text: 'b 2. bis 3) c' },
      { n: 3, text: 'c' },
    ])
  })

  it('un seul point, ou des nombres qui ne sont pas des marqueurs : un seul champ', () => {
    expect(splitQuestionPoints('1. Seul point ?').points).toEqual([])
    expect(splitQuestionPoints('Version 2.0 ou 3.1 ? Voir #23. 500 caractères.').points).toEqual([])
    expect(splitQuestionPoints('Étapes 2. puis 3. sans 1').points).toEqual([])
  })

  it('reste linéaire sur une entrée hostile de taille maximale', () => {
    const body = '1. '.repeat(1_333)
    const started = Date.now()
    expect(splitQuestionPoints(body).points).toEqual([])
    expect(Date.now() - started).toBeLessThan(200)
  })
})

describe('splitQuestionPoints : numéros pris dans une phrase (revue phase 1)', () => {
  it('un nombre lointain dans une phrase n’est pas un point (« avec 10. »)', () => {
    const split = splitQuestionPoints(
      'Deux choix : 1. garder le cache 2. le purger. On a testé avec 10. Ça tient.',
    )
    expect(split.points.map((point) => point.n)).toEqual([1, 2])
    expect(split.points[1]?.text).toBe('le purger. On a testé avec 10. Ça tient.')
  })

  it('un « 1. » isolé avant la vraie liste n’empêche pas de la reconnaître', () => {
    const split = splitQuestionPoints('Comme dit à l’étape 1. du plan : 1) A 2) B')
    expect(split.points).toEqual([
      { n: 1, text: 'A' },
      { n: 2, text: 'B' },
    ])
    expect(split.intro).toBe('Comme dit à l’étape 1. du plan :')
  })
})

describe('compareOpenQuestions', () => {
  it('la plus ancienne d’abord, puis par workspace et seq', () => {
    const at = '2026-11-20T10:00:00.000Z'
    const questions = [
      { createdAt: at, workspaceId: 'ws-b', seq: 1 },
      { createdAt: '2026-11-19T10:00:00.000Z', workspaceId: 'ws-z', seq: 9 },
      { createdAt: at, workspaceId: 'ws-a', seq: 7 },
      { createdAt: at, workspaceId: 'ws-a', seq: 3 },
    ]
    expect(
      [...questions].sort(compareOpenQuestions).map((q) => `${q.workspaceId}#${String(q.seq)}`),
    ).toEqual(['ws-z#9', 'ws-a#3', 'ws-a#7', 'ws-b#1'])
  })
})

describe('formatPointAnswers', () => {
  const points = [
    { n: 1, text: 'a' },
    { n: 2, text: 'b' },
    { n: 4, text: 'd' },
  ]

  it('un point par ligne, numéro de la question, points sans réponse omis', () => {
    expect(formatPointAnswers(points, ['  401, formulaire masqué ', '', 'En caractères'])).toBe(
      '1. 401, formulaire masqué\n4. En caractères',
    )
  })

  it('aucune réponse : null', () => {
    expect(formatPointAnswers(points, ['', '  '])).toBeNull()
  })
})
