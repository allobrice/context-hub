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
