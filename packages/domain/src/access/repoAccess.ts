/**
 * Accès d'un utilisateur aux repos GitHub, d'après la GitHub App (PR 9 du plan de déploiement).
 * Règle unique, appliquée par le serveur à tout objet rattaché à un repo (contexte de portée
 * `project`, mission) :
 * - accès non restreint (pas de GitHub configuré : poste local, connexion de dev) : tout est visible ;
 * - repo d'un propriétaire **vérifiable** (org ou compte où l'App est installée) : visible si GitHub
 *   confirme l'accès de l'utilisateur ;
 * - repo d'un autre propriétaire (invérifiable) : visible de son créateur seul.
 * GitHub ignore la casse : les comparaisons se font en minuscules.
 */
export type RepoAccess =
  | { readonly kind: 'unrestricted' }
  | {
      readonly kind: 'restricted'
      /** Repos accessibles (`owner/name`, minuscules). */
      readonly repos: ReadonlySet<string>
      /** Propriétaires dont l'accès est vérifiable (minuscules). */
      readonly owners: ReadonlySet<string>
    }

export const UNRESTRICTED_REPO_ACCESS: RepoAccess = { kind: 'unrestricted' }

/** Au-delà, un accès non revérifié est tenu pour vide (fail closed). */
export const REPO_ACCESS_STALE_MS = 24 * 60 * 60 * 1000

/** Clé de comparaison d'un repo `owner/name` : minuscules, espaces retirés. */
export function repoKey(repo: string): string {
  return repo.trim().toLowerCase()
}

/** Propriétaire d'un repo `owner/name` (minuscules). */
export function repoOwner(repo: string): string {
  return repoKey(repo).split('/', 1)[0] ?? ''
}

export function restrictedRepoAccess(
  repos: Iterable<string>,
  owners: Iterable<string>,
): RepoAccess {
  return {
    kind: 'restricted',
    repos: new Set([...repos].map(repoKey)),
    owners: new Set([...owners].map(repoKey)),
  }
}

/** L'utilisateur voit-il un objet rattaché à `repo` ? `isCreator` : il l'a créé. */
export function canSeeRepo(access: RepoAccess, repo: string, isCreator: boolean): boolean {
  if (access.kind === 'unrestricted') return true
  if (access.owners.has(repoOwner(repo))) return access.repos.has(repoKey(repo))
  return isCreator
}

/**
 * Peut-il rattacher un nouvel objet à `repo` (créer une mission, un contexte de projet) ? Un repo
 * vérifiable doit lui être accessible ; un repo invérifiable reste permis (il en sera le créateur,
 * donc le seul à le voir).
 */
export function canUseRepo(access: RepoAccess, repo: string): boolean {
  return canSeeRepo(access, repo, true)
}
