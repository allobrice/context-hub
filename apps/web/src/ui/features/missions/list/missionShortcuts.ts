/**
 * Clavier de la file des missions (SPEC-UX §2) : J / K (et flèches, dans la liste) pour naviguer,
 * X pour cocher, V pour valider, E pour modifier, Entrée pour ouvrir le détail, Échap pour vider la
 * sélection. Fonctions pures : la page décide quoi faire de la commande.
 */

export type MissionShortcut =
  'next' | 'previous' | 'toggle' | 'validate' | 'edit' | 'open' | 'clear'

const LETTERS: Readonly<Record<string, MissionShortcut>> = {
  j: 'next',
  k: 'previous',
  x: 'toggle',
  v: 'validate',
  e: 'edit',
}

/** Ce qu'il faut savoir de la touche et de sa cible (sous-ensemble de `KeyboardEvent`). */
export interface ShortcutKey {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  /** Touche maintenue : V, X et E ne se répètent pas (une validation par appui). */
  readonly repeat: boolean
  /**
   * La cible est dans la zone liste + aperçu. Hors de cette zone (barre latérale, onglets, page),
   * aucun raccourci d'une lettre n'agit (WCAG 2.1.4) : une frappe égarée ne valide rien.
   */
  readonly inZone: boolean
  /** La cible est un champ de saisie, ou est dans un dialog ou un menu ouvert. */
  readonly inField: boolean
  /** La cible est un bouton, un lien ou une case : Entrée et Espace lui appartiennent. */
  readonly onControl: boolean
  /** La cible est une case à cocher : Entrée n'ouvre rien. */
  readonly onCheckbox: boolean
  /** La cible est dans la liste des missions (les flèches y naviguent). */
  readonly inList: boolean
}

const NO_REPEAT: ReadonlySet<MissionShortcut> = new Set(['toggle', 'validate', 'edit'])

/**
 * Commande associée à la touche, ou null : hors de la zone liste + aperçu, dans un champ, un
 * dialog, un menu, ou avec Ctrl/⌘/Alt.
 */
export function shortcutFor(event: ShortcutKey): MissionShortcut | null {
  if (!event.inZone || event.inField || event.ctrlKey || event.metaKey || event.altKey) return null
  if (event.key === 'Escape') return 'clear'
  if (event.key === 'Enter') {
    return event.onCheckbox || (event.onControl && !event.inList) ? null : 'open'
  }
  if (event.inList && event.key === 'ArrowDown') return 'next'
  if (event.inList && event.key === 'ArrowUp') return 'previous'
  const command = LETTERS[event.key.toLowerCase()] ?? null
  return command !== null && event.repeat && NO_REPEAT.has(command) ? null : command
}

/** Élément où la frappe appartient à l'utilisateur : champ, zone éditable, dialog ou menu ouverts. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('dialog[open], [role="menu"], [role="dialog"]') !== null) return true
  if (target instanceof HTMLElement && target.isContentEditable) return true
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLInputElement && target.type !== 'checkbox' && target.type !== 'radio'
}

/** Bouton, lien ou case : Entrée les active déjà. */
export function isControlTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a[href], input') !== null
}

/** Mission voisine de `slug` (`delta` = +1 suivante, -1 précédente), bornée aux extrémités. */
export function neighbour(
  slugs: readonly string[],
  slug: string | null,
  delta: 1 | -1,
): string | null {
  if (slugs.length === 0) return null
  const index = slug === null ? -1 : slugs.indexOf(slug)
  if (index === -1) return slugs[0] ?? null
  return slugs[Math.min(slugs.length - 1, Math.max(0, index + delta))] ?? null
}

/**
 * Mission à afficher quand `slug` quitte la liste (validée, rejetée) : la suivante, sinon la
 * précédente, sinon aucune.
 */
export function successor(slugs: readonly string[], slug: string): string | null {
  const index = slugs.indexOf(slug)
  if (index === -1) return slugs[0] ?? null
  return slugs[index + 1] ?? slugs[index - 1] ?? null
}
