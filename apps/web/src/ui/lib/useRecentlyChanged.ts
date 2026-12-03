import { useEffect, useRef, useState } from 'react'

const NONE: ReadonlySet<string> = new Set()

interface Snapshot {
  readonly listKey: string
  readonly versions: ReadonlyMap<string, string>
}

/**
 * Identifiants des lignes apparues ou modifiées depuis le rendu précédent de la même liste, pendant
 * `durationMs` (mise en évidence brève, sans effet sur le focus ni l'ordre).
 *
 * `listKey` identifie la liste affichée (page, filtre, tri) : quand elle change, la liste précédente
 * n'est plus comparable et rien n'est marqué. `items` à `undefined` (chargement, données de
 * remplacement) est ignoré. Rien n'est marqué au premier rendu ni si la liste précédente était vide.
 */
export function useRecentlyChanged<T>(
  items: readonly T[] | undefined,
  id: (item: T) => string,
  version: (item: T) => string,
  durationMs = 1_500,
  listKey = '',
): ReadonlySet<string> {
  const [marked, setMarked] = useState<ReadonlySet<string>>(NONE)
  const previous = useRef<Snapshot | null>(null)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const accessors = useRef({ id, version })

  useEffect(() => {
    accessors.current = { id, version }
  })

  useEffect(() => {
    if (items === undefined) return
    const versions = new Map(
      items.map((item) => [accessors.current.id(item), accessors.current.version(item)]),
    )
    const before = previous.current
    previous.current = { listKey, versions }
    if (before?.listKey !== listKey || before.versions.size === 0) return

    const changed = [...versions]
      .filter(([key, value]) => before.versions.get(key) !== value)
      .map(([key]) => key)
    if (changed.length === 0) return

    setMarked((current) => new Set([...current, ...changed]))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setMarked((current) => new Set([...current].filter((key) => !changed.includes(key))))
    }, durationMs)
    timers.current.add(timer)
  }, [items, listKey, durationMs])

  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])

  return marked
}
