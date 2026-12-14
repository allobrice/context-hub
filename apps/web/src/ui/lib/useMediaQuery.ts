import { useCallback, useSyncExternalStore } from 'react'

/**
 * Vrai tant que la media query correspond (`(max-width: 1099px)`…). Sans `matchMedia` (tests jsdom,
 * rendu hors navigateur) : faux, c'est-à-dire la disposition desktop.
 */
export function useMediaQuery(query: string): boolean {
  // Stable tant que `query` ne change pas : sinon `useSyncExternalStore` se réabonne à chaque rendu.
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => undefined
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => {
        list.removeEventListener('change', onChange)
      }
    },
    [query],
  )
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  )
}
