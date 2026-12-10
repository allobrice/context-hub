import { describe, expect, it } from 'vitest'

import {
  canSeeRepo,
  canUseRepo,
  repoKey,
  repoOwner,
  restrictedRepoAccess,
  UNRESTRICTED_REPO_ACCESS,
} from './repoAccess.ts'

const access = restrictedRepoAccess(['AlloVoisins/ILokYou-Site'], ['AlloVoisins'])

describe('repoAccess', () => {
  it('clé et propriétaire en minuscules', () => {
    expect(repoKey(' AlloVoisins/Front ')).toBe('allovoisins/front')
    expect(repoOwner('AlloVoisins/Front')).toBe('allovoisins')
  })

  it('non restreint : tout est visible', () => {
    expect(canSeeRepo(UNRESTRICTED_REPO_ACCESS, 'any/repo', false)).toBe(true)
  })

  it('repo vérifiable : visible si GitHub confirme l’accès, casse ignorée, créateur ou non', () => {
    expect(canSeeRepo(access, 'allovoisins/ilokyou-site', false)).toBe(true)
    expect(canSeeRepo(access, 'AlloVoisins/Secret-Repo', false)).toBe(false)
    expect(canSeeRepo(access, 'AlloVoisins/Secret-Repo', true)).toBe(false)
  })

  it('repo invérifiable (hors org) : visible du créateur seul', () => {
    expect(canSeeRepo(access, 'allobrice/context-hub', true)).toBe(true)
    expect(canSeeRepo(access, 'allobrice/context-hub', false)).toBe(false)
  })

  it('rattacher un nouvel objet : repo vérifiable accessible, ou invérifiable', () => {
    expect(canUseRepo(access, 'AlloVoisins/ILokYou-Site')).toBe(true)
    expect(canUseRepo(access, 'AlloVoisins/Secret-Repo')).toBe(false)
    expect(canUseRepo(access, 'allobrice/context-hub')).toBe(true)
  })
})
