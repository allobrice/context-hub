import { hashKey, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Navigate, useLocation } from 'react-router'

import { isUnauthorized } from '../../../application/errors.ts'
import { LoadErrorState } from '../../components/LoadErrorState/LoadErrorState.tsx'
import { AppLayout } from '../layout/AppLayout.tsx'
import styles from '../pages/PageStatus.module.scss'
import { paths } from '../paths.ts'
import { queryKeys, useCurrentSession } from '../queries.ts'

/**
 * Garde de l'application : sans session (401), redirige vers l'écran de connexion en gardant la page
 * demandée. Une requête ou une mutation refusée en 401 en cours de route (session expirée, compte
 * désactivé) fait revérifier la session, donc revenir à la connexion.
 */
export function AuthenticatedLayout() {
  const location = useLocation()
  const queryClient = useQueryClient()
  const current = useCurrentSession()

  useEffect(() => {
    const recheck = (error: unknown) => {
      if (isUnauthorized(error)) void queryClient.invalidateQueries({ queryKey: queryKeys.session })
    }
    const sessionHash = hashKey(queryKeys.session)
    const unsubscribeQueries = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'error' &&
        event.query.queryHash !== sessionHash
      )
        recheck(event.action.error)
    })
    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') recheck(event.action.error)
    })
    return () => {
      unsubscribeQueries()
      unsubscribeMutations()
    }
  }, [queryClient])

  if (current.isPending) return null
  if (current.isError) {
    if (isUnauthorized(current.error)) {
      return <Navigate to={paths.login(location.pathname + location.search)} replace />
    }
    return (
      <div className={styles.page}>
        <LoadErrorState
          error={current.error}
          title="Le serveur Context Hub ne répond pas"
          onRetry={() => void current.refetch()}
        >
          La session n’a pas pu être vérifiée.
        </LoadErrorState>
      </div>
    )
  }
  return <AppLayout />
}
