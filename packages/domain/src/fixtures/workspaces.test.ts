import { describe, expect, it } from 'vitest'

import { answeredSeqs, openQuestions, splitQuestionPoints } from '../workspaces/questions.ts'
import { DEMO_NOW } from './now.ts'
import { AVIS_CLIENTS_ID, AVIS_OPEN_QUESTION_SEQ, WORKSPACE_FIXTURES } from './workspaces.ts'

function workspace(id: string) {
  const fixture = WORKSPACE_FIXTURES.find((candidate) => candidate.workspace.id === id)
  if (fixture === undefined) throw new Error(`fixture absente : ${id}`)
  return fixture
}

const DAY = 24 * 60 * 60 * 1000

describe('fixtures des workspaces : avis-clients (SPEC-UX §0, maquette 04)', () => {
  const { workspace: avis, entries } = workspace(AVIS_CLIENTS_ID)
  const count = (kind: string) => entries.filter((entry) => entry.kind === kind).length

  it('20 entrées système, 4 questions dont 3 résolues, #25 seule ouverte', () => {
    expect(count('system')).toBe(20)
    expect(count('question')).toBe(4)
    expect(openQuestions(entries, answeredSeqs(entries)).map((entry) => entry.seq)).toEqual([
      AVIS_OPEN_QUESTION_SEQ,
    ])
  })

  it('#25 se découpe en 3 points et date de 6 jours, sans activité depuis', () => {
    const question = entries.find((entry) => entry.seq === AVIS_OPEN_QUESTION_SEQ)
    expect(question?.kind).toBe('question')
    const split = splitQuestionPoints(question?.body ?? '')
    expect(split.points.map((point) => point.n)).toEqual([1, 2, 3])
    expect(split.intro).toContain('malgré #23')
    expect(Date.parse(entries.at(-1)?.createdAt ?? '')).toBe(Date.parse(avis.lastActivityAt))
    expect(Date.parse(DEMO_NOW) - Date.parse(avis.lastActivityAt)).toBe(6 * DAY)
  })

  it('chaque réponse vise une question antérieure du même workspace', () => {
    for (const { entries: all } of WORKSPACE_FIXTURES) {
      for (const entry of all.filter((candidate) => candidate.replyTo !== null)) {
        const target = all.find((candidate) => candidate.seq === entry.replyTo)
        expect(target?.kind).toBe('question')
        expect(target?.seq ?? Infinity).toBeLessThan(entry.seq)
      }
    }
  })
})
