import { describe, expect, it } from 'vitest'

import { safeReturnTo } from './returnTo.ts'

describe('safeReturnTo', () => {
  it.each(['/', '/missions?tab=prêtes', '/contexts/ctx-1#versions'])('garde « %s »', (path) => {
    expect(safeReturnTo(path)).toBe(path)
  })

  it.each([
    undefined,
    '',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'missions',
    '/a\nb',
    `/${'x'.repeat(2001)}`,
  ])('remplace « %s » par /', (raw) => {
    expect(safeReturnTo(raw)).toBe('/')
  })
})
