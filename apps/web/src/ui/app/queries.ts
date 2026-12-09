import { useQuery } from '@tanstack/react-query'

import { useServices } from './providers/servicesContext.ts'

/** Clés de cache TanStack Query, centralisées pour l'invalidation après mutation. */
export const queryKeys = {
  session: ['auth', 'session'] as const,
  loginProviders: ['auth', 'providers'] as const,
  overview: ['workspace', 'overview'] as const,
  contexts: ['contexts'] as const,
  tags: ['taxonomy', 'tags'] as const,
  collections: ['taxonomy', 'collections'] as const,
}

/** Données de navigation (sidebar, options de filtres). */
export function useWorkspaceOverview() {
  const { overview } = useServices()
  return useQuery({ queryKey: queryKeys.overview, queryFn: () => overview.getOverview() })
}

/** Session de l'UI : utilisateur connecté, ou UnauthorizedError (écran de connexion). */
export function useCurrentSession() {
  const { session } = useServices()
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: () => session.current(),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
}
