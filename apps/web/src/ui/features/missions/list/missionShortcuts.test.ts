import { describe, expect, it } from 'vitest'

import {
  isTypingTarget,
  neighbour,
  shortcutFor,
  successor,
  type ShortcutKey,
} from './missionShortcuts.ts'

const key = (value: string, patch: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key: value,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  inZone: true,
  inField: false,
  onControl: false,
  onCheckbox: false,
  inList: false,
  ...patch,
})

describe('shortcutFor', () => {
  it('J / K, X, V, E, Entrée, Échap ; casse ignorée', () => {
    expect(shortcutFor(key('j'))).toBe('next')
    expect(shortcutFor(key('K'))).toBe('previous')
    expect(shortcutFor(key('x'))).toBe('toggle')
    expect(shortcutFor(key('v'))).toBe('validate')
    expect(shortcutFor(key('e'))).toBe('edit')
    expect(shortcutFor(key('Enter'))).toBe('open')
    expect(shortcutFor(key('Escape'))).toBe('clear')
    expect(shortcutFor(key('q'))).toBeNull()
  })

  it('ignorés dans un champ, un dialog ou un menu, et avec Ctrl, ⌘ ou Alt', () => {
    expect(shortcutFor(key('v', { inField: true }))).toBeNull()
    expect(shortcutFor(key('Escape', { inField: true }))).toBeNull()
    expect(shortcutFor(key('k', { ctrlKey: true }))).toBeNull()
    expect(shortcutFor(key('v', { metaKey: true }))).toBeNull()
    expect(shortcutFor(key('j', { altKey: true }))).toBeNull()
  })

  it('hors de la zone liste + aperçu : aucun raccourci (WCAG 2.1.4)', () => {
    expect(shortcutFor(key('v', { inZone: false }))).toBeNull()
    expect(shortcutFor(key('j', { inZone: false }))).toBeNull()
    expect(shortcutFor(key('Escape', { inZone: false }))).toBeNull()
  })

  it('touche maintenue : V, X et E ne se répètent pas, J et K si', () => {
    expect(shortcutFor(key('v', { repeat: true }))).toBeNull()
    expect(shortcutFor(key('x', { repeat: true }))).toBeNull()
    expect(shortcutFor(key('e', { repeat: true }))).toBeNull()
    expect(shortcutFor(key('j', { repeat: true }))).toBe('next')
  })

  it('Entrée sur une case à cocher n’ouvre rien', () => {
    expect(
      shortcutFor(key('Enter', { onControl: true, onCheckbox: true, inList: true })),
    ).toBeNull()
  })

  it('flèches seulement dans la liste ; Entrée laissée aux boutons hors de la liste', () => {
    expect(shortcutFor(key('ArrowDown'))).toBeNull()
    expect(shortcutFor(key('ArrowDown', { inList: true }))).toBe('next')
    expect(shortcutFor(key('ArrowUp', { inList: true }))).toBe('previous')
    expect(shortcutFor(key('Enter', { onControl: true }))).toBeNull()
    expect(shortcutFor(key('Enter', { onControl: true, inList: true }))).toBe('open')
  })
})

describe('isTypingTarget', () => {
  it('champs de saisie, zones éditables, dialogs et menus ; pas les cases ni les boutons', () => {
    const make = (html: string) => {
      document.body.innerHTML = html
      return document.querySelector('[data-target]')
    }
    expect(isTypingTarget(make('<input data-target type="text">'))).toBe(true)
    expect(isTypingTarget(make('<textarea data-target></textarea>'))).toBe(true)
    expect(isTypingTarget(make('<input data-target type="checkbox">'))).toBe(false)
    expect(isTypingTarget(make('<button data-target>ok</button>'))).toBe(false)
    expect(isTypingTarget(make('<div role="menu"><button data-target>a</button></div>'))).toBe(true)
    expect(isTypingTarget(make('<dialog open><button data-target>a</button></dialog>'))).toBe(true)
    expect(isTypingTarget(null)).toBe(false)
    document.body.innerHTML = ''
  })
})

describe('neighbour et successor', () => {
  const slugs = ['a', 'b', 'c']

  it('voisine bornée aux extrémités ; sans sélection connue, la première', () => {
    expect(neighbour(slugs, 'a', 1)).toBe('b')
    expect(neighbour(slugs, 'c', 1)).toBe('c')
    expect(neighbour(slugs, 'a', -1)).toBe('a')
    expect(neighbour(slugs, 'z', 1)).toBe('a')
    expect(neighbour(slugs, null, -1)).toBe('a')
    expect(neighbour([], 'a', 1)).toBeNull()
  })

  it('après le départ d’une mission : la suivante, sinon la précédente, sinon aucune', () => {
    expect(successor(slugs, 'a')).toBe('b')
    expect(successor(slugs, 'c')).toBe('b')
    expect(successor(['a'], 'a')).toBeNull()
  })
})
