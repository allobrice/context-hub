import { describe, expect, it } from 'vitest'

import type { LocalDraft } from '../../../application/ports/DraftStorage.ts'
import type { AgentToken } from '../../../application/ports/TokenRepository.ts'
import type { MyDraft } from '@mnemo/domain/context/drafts.ts'
import { toContextId } from '@mnemo/domain/context/types.ts'

import {
  commonBatch,
  compareToValidate,
  draftBlockers,
  nextExpiringToken,
  urgencyLabel,
} from './inboxPresentation.ts'

const NOW = new Date('2026-11-23T10:12:00.000Z')
const inHours = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString()

describe('accueil « À traiter » : présentation', () => {
  it('tri : priorité, puis expiration la plus proche', () => {
    const missions = [
      { slug: 'c', priority: 'P2' as const, expiresAt: inHours(1) },
      { slug: 'b', priority: 'P1' as const, expiresAt: inHours(50) },
      { slug: 'a', priority: 'P1' as const, expiresAt: inHours(10) },
    ]
    expect([...missions].sort(compareToValidate).map((mission) => mission.slug)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('urgence : la plus proche sous 72 h, sinon rien', () => {
    expect(urgencyLabel([{ expiresAt: inHours(80) }, { expiresAt: inHours(73) }], NOW)).toBeNull()
    expect(urgencyLabel([{ expiresAt: inHours(80) }, { expiresAt: inHours(71) }], NOW)).toBe(
      'expirent dans 2 j',
    )
    expect(urgencyLabel([{ expiresAt: inHours(5.5) }], NOW)).toBe('expire dans 6 h')
    expect(urgencyLabel([{ expiresAt: inHours(-1) }], NOW)).toBe('expire aujourd’hui')
    expect(urgencyLabel([], NOW)).toBeNull()
  })

  it('lot commun : toutes les missions du même lot, sinon null', () => {
    const lot = (batchId: string | null) => ({
      origin: { label: 'Perf déconnecté', batchId, session: null, createdBy: 'brice' },
    })
    expect(commonBatch([lot('perf'), lot('perf')])).toEqual({
      batchId: 'perf',
      label: 'Perf déconnecté',
    })
    expect(commonBatch([lot('perf'), lot('audit')])).toBeNull()
    expect(commonBatch([lot(null)])).toBeNull()
    expect(commonBatch([])).toBeNull()
  })

  it('blocages : la copie locale (faux positifs justifiés) prime sur le serveur', () => {
    const draft: MyDraft = {
      id: toContextId('ctx-1'),
      slug: 'contrat',
      title: 'Contrat',
      description: '',
      version: 1,
      published: false,
      updatedAt: NOW.toISOString(),
      blockers: ['version-note-empty'],
    }
    expect(draftBlockers(draft, null)).toEqual(['version-note-empty'])
    const local: LocalDraft = {
      draft: {
        title: 'Contrat',
        slug: 'contrat',
        description: '',
        collectionId: null,
        tags: [],
        scope: { kind: 'personal', owner: 'brice' },
        content: '# Contrat',
        versionNote: 'Première version',
      },
      falsePositives: [],
      baseVersion: null,
      savedAt: NOW.toISOString(),
    }
    expect(draftBlockers(draft, local)).toEqual([])
  })

  it('prochain jeton actif à expirer', () => {
    const token = (id: string, status: AgentToken['status'], expiresAt: string | null) => ({
      id,
      label: id,
      createdAt: NOW.toISOString(),
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      status,
    })
    expect(
      nextExpiringToken([
        token('loin', 'active', inHours(900)),
        token('revoque', 'revoked', inHours(1)),
        token('proche', 'active', inHours(100)),
        token('sans-fin', 'active', null),
      ])?.id,
    ).toBe('proche')
    expect(nextExpiringToken([token('sans-fin', 'active', null)])).toBeNull()
  })
})
