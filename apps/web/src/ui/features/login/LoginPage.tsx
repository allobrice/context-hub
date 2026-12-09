import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, type SubmitEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router'

import { safeReturnTo } from '@context-hub/domain/shared/returnTo.ts'
import { isUnauthorized } from '../../../application/errors.ts'
import { Button } from '../../components/Button/Button.tsx'
import { buttonClassName } from '../../components/Button/buttonClassName.ts'
import { Field, TextInput } from '../../components/Field/Field.tsx'
import { failureMessage } from '../../lib/errors.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { queryKeys, useCurrentSession } from '../../app/queries.ts'
import { loginErrorMessage } from './loginMessages.ts'
import styles from './LoginPage.module.scss'

/** Page où revenir : jamais l'écran de connexion lui-même (boucle). */
function returnPath(raw: string | null): string {
  const path = safeReturnTo(raw)
  return path === '/login' || path.startsWith('/login?') ? '/' : path
}

/** Écran de connexion : GitHub (org AlloVoisins) et, en dev, connexion sans GitHub. */
export function LoginPage() {
  const [params] = useSearchParams()
  const returnTo = returnPath(params.get('returnTo'))
  const error = params.get('error')
  const { session } = useServices()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const userFieldId = useId()
  const current = useCurrentSession()
  const providers = useQuery({
    queryKey: queryKeys.loginProviders,
    queryFn: () => session.providers(),
  })
  const devLogin = useMutation({
    mutationFn: (userId: string) => session.devLogin(userId),
    onSuccess: async () => {
      await queryClient.resetQueries({ queryKey: queryKeys.session })
      await navigate(returnTo, { replace: true })
    },
  })

  if (current.isSuccess) return <Navigate to={returnTo} replace />

  const submitDevLogin = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const userId = new FormData(event.currentTarget).get('userId')
    if (typeof userId === 'string' && userId.trim() !== '') devLogin.mutate(userId.trim())
  }

  const offered = providers.data
  return (
    <main className={styles.page}>
      <title>Connexion · Context Hub</title>
      <section className={styles.card} aria-labelledby="login-title">
        <h1 id="login-title" className={styles.title}>
          Context Hub
        </h1>
        <p className={styles.lead}>Connectez-vous pour accéder aux contextes et aux missions.</p>
        {error !== null && (
          <p role="alert" className={styles.error}>
            {loginErrorMessage(error)}
          </p>
        )}
        {providers.isError && (
          <p role="alert" className={styles.error}>
            Le serveur Context Hub ne répond pas. {failureMessage(providers.error)}
          </p>
        )}
        {offered?.github === true && (
          <a className={buttonClassName({ variant: 'primary' })} href={session.loginUrl(returnTo)}>
            Se connecter avec GitHub
          </a>
        )}
        {offered?.devLogin === true && (
          <form className={styles.devLogin} onSubmit={submitDevLogin}>
            <Field
              label="Identifiant (connexion de dev)"
              htmlFor={userFieldId}
              hint="Compte existant de la base locale, sans GitHub."
            >
              <TextInput id={userFieldId} name="userId" defaultValue="brice" mono required />
            </Field>
            <Button type="submit" disabled={devLogin.isPending}>
              Connexion de dev
            </Button>
            {devLogin.isError && (
              <p role="alert" className={styles.error}>
                {isUnauthorized(devLogin.error)
                  ? 'Compte inconnu ou désactivé.'
                  : failureMessage(devLogin.error)}
              </p>
            )}
          </form>
        )}
        {offered !== undefined && !offered.github && !offered.devLogin && (
          <p className={styles.error}>Aucun moyen de connexion n’est configuré sur ce serveur.</p>
        )}
      </section>
    </main>
  )
}
