import { describe, expect, it } from 'vitest'

import type { WorkspaceEntry } from '@mnemo/domain/workspaces/types.ts'

import {
  activeSessionsLabel,
  authorLines,
  elapsedDays,
  isInJournalView,
  journalViewCount,
  unansweredLabel,
  formatDuration,
  formatElapsed,
  isBlockedWrite,
  minutesLeft,
  participantActivity,
  proposalFromEntry,
  sessionsLabel,
} from './workspacePresentation.ts'

const NOW = new Date('2026-11-23T10:12:00.000Z')
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString()

const DECISION: WorkspaceEntry = {
  workspaceId: 'ws',
  seq: 47,
  kind: 'decision',
  body: 'Le cookie de session s’appelle av_session. POST /auth/session remplace POST /auth/token.',
  files: ['server/api/auth/session.post.ts'],
  author: { userId: 'brice', userName: 'Brice', sessionLabel: 'api-1', repo: 'allovoisins/api' },
  redactions: 0,
  suspicious: false,
  replyTo: null,
  createdAt: ago(120),
}

describe('présentation des workspaces', () => {
  it('formatElapsed : secondes puis format relatif (maquette 26)', () => {
    expect(formatElapsed(ago(2), NOW)).toBe('à l’instant')
    expect(formatElapsed(ago(40), NOW)).toBe('il y a 40 s')
    expect(formatElapsed(ago(120), NOW)).toBe('il y a 2 min')
  })

  it('participantActivity : actif ou « inactif · 25 min »', () => {
    expect(participantActivity(ago(0), true, NOW)).toBe('à l’instant')
    expect(participantActivity(ago(25 * 60), false, NOW)).toBe('inactif · 25 min')
  })

  it('minutesLeft et sessionsLabel', () => {
    expect(
      minutesLeft({ expiresAt: new Date(NOW.getTime() + 22 * 60_000).toISOString() }, NOW),
    ).toBe(22)
    expect(minutesLeft({ expiresAt: ago(60) }, NOW)).toBe(0)
    expect(sessionsLabel(3, 4)).toBe('3 actives / 4')
    expect(sessionsLabel(1, 2)).toBe('1 active / 2')
  })

  it('formatDuration : « 2 h 20 » (maquette 28)', () => {
    expect(formatDuration('2026-11-23T08:00:00Z', '2026-11-23T10:20:00Z')).toBe('2 h 20')
    expect(formatDuration('2026-11-23T08:00:00Z', '2026-11-23T08:45:00Z')).toBe('45 min')
    expect(formatDuration('2026-11-01T08:00:00Z', '2026-11-04T08:00:00Z')).toBe('3 j')
  })

  it('auteur : session et « utilisateur · repo », ou mnemo et la source', () => {
    expect(authorLines(DECISION.author)).toEqual({
      session: 'api-1',
      detail: 'Brice · allovoisins/api',
    })
    expect(authorLines({ system: 'hook' })).toEqual({
      session: 'mnemo',
      detail: 'hook PreToolUse',
    })
    expect(authorLines({ system: 'mission' })).toEqual({
      session: 'mnemo',
      detail: 'mission',
    })
    expect(isBlockedWrite({ ...DECISION, kind: 'system', author: { system: 'hook' } })).toBe(true)
  })

  it('proposalFromEntry : titre (première phrase), source citée, fichiers', () => {
    const proposal = proposalFromEntry({ slug: 'migration-auth', title: 'Migration' }, DECISION)
    expect(proposal.title).toBe('Le cookie de session s’appelle av_session.')
    expect(proposal.description).toBe('Décision #47 du workspace migration-auth')
    expect(proposal.content).toContain('> Proposé depuis la décision #47 (api-1)')
    expect(proposal.content).toContain('- `server/api/auth/session.post.ts`')
  })
})

describe('journal compact et questions (refonte UX, maquette 04)', () => {
  const at = (kind: WorkspaceEntry['kind'], system?: 'hook' | 'claim'): WorkspaceEntry => ({
    ...DECISION,
    kind,
    author: system === undefined ? DECISION.author : { system },
  })

  it('Échanges : tout sauf le système, sauf une écriture bloquée par le hook', () => {
    expect(isInJournalView(at('note'), 'exchanges', false)).toBe(true)
    expect(isInJournalView(at('handoff'), 'exchanges', false)).toBe(true)
    expect(isInJournalView(at('system', 'claim'), 'exchanges', false)).toBe(false)
    expect(isInJournalView(at('system', 'claim'), 'exchanges', true)).toBe(true)
    expect(isInJournalView(at('system', 'hook'), 'exchanges', false)).toBe(true)
  })

  it('Décisions et Questions : leur type seulement, jamais le système', () => {
    expect(isInJournalView(at('decision'), 'decision', true)).toBe(true)
    expect(isInJournalView(at('note'), 'decision', true)).toBe(false)
    expect(isInJournalView(at('system', 'hook'), 'question', true)).toBe(false)
  })

  it('Questions résolues : les questions qui ne sont plus ouvertes', () => {
    const question = { ...at('question'), seq: 25 }
    const known = (open: number[], knownSeq = 30) => ({ open: new Set(open), knownSeq })
    expect(isInJournalView(question, 'resolved', false, known([25]))).toBe(false)
    expect(isInJournalView(question, 'resolved', false, known([3]))).toBe(true)
    expect(isInJournalView(at('decision'), 'resolved', false, known([]))).toBe(false)
    // Plus récente que le détail (reçue en direct) : pas encore « résolue ».
    expect(isInJournalView(question, 'resolved', false, known([3], 24))).toBe(false)
  })

  it('compteurs des puces : Échanges exclut le système', () => {
    const counts = { note: 1, decision: 2, question: 4, handoff: 0, status: 0, system: 20 }
    expect(journalViewCount('exchanges', counts)).toBe(7)
    expect(journalViewCount('question', counts)).toBe(4)
  })

  it('libellés : sessions actives, jours écoulés, questions sans réponse', () => {
    expect(activeSessionsLabel(0, 5)).toBe('0 active sur 5')
    expect(activeSessionsLabel(3, 4)).toBe('3 actives sur 4')
    expect(elapsedDays(ago(6 * 86_400 + 60), NOW)).toBe(6)
    expect(unansweredLabel(1, ago(6 * 86_400 + 60), NOW)).toBe('1 sans réponse depuis 6 j')
    expect(unansweredLabel(2, ago(3 * 3600 + 5), NOW)).toBe('2 sans réponse depuis 3 h')
    expect(unansweredLabel(1, ago(10), NOW)).toBe('1 sans réponse depuis 1 min')
  })
})
