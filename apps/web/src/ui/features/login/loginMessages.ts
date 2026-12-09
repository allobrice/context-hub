import { isUnauthorized } from '../../../application/errors.ts'
import { technicalCode } from '../../lib/errors.ts'

/** Raisons d'un refus de connexion (`/login?error=`), envoyées par le serveur. */
export const LOGIN_ERRORS: Readonly<Record<string, string>> = {
  unavailable: 'La connexion GitHub n’est pas configurée sur ce serveur.',
  state_mismatch:
    'La connexion a expiré ou a été ouverte dans un autre onglet. Recommencez depuis ce bouton.',
  code_rejected: 'GitHub n’a pas accordé l’autorisation. Recommencez si c’était une erreur.',
  not_member: 'Ce compte GitHub n’est pas membre actif de l’organisation autorisée.',
  account_conflict:
    'Ce compte GitHub ne peut pas être rattaché automatiquement à un compte existant. Contactez la personne qui administre Context Hub.',
  provider_error: 'GitHub ne répond pas. Réessayez dans un instant.',
}

/** Message d'un refus, ou un message générique pour une raison inconnue (paramètre d'URL libre). */
export function loginErrorMessage(reason: string): string {
  return LOGIN_ERRORS[reason] ?? 'La connexion a échoué. Recommencez.'
}

/**
 * Moyens de connexion illisibles. Un 401 sur cette route publique vient d'un serveur antérieur à la
 * connexion de l'UI (image Docker à reconstruire, autre processus sur le port) : pas d'une session.
 */
export function providersErrorMessage(error: unknown): string {
  if (isUnauthorized(error)) {
    return 'Ce serveur ne propose pas la connexion de l’UI : il est sans doute d’une version antérieure. Mettez-le à jour (en Docker : docker compose up -d --build server web).'
  }
  const code = technicalCode(error)
  return `Le serveur Context Hub ne répond pas${code === undefined ? '' : ` (${code})`}. Réessayez dans un instant.`
}
