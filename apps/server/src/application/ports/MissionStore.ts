/**
 * Persistance des Missions. Les invariants de concurrence vivent ICI : chaque écriture est UNE
 * transaction qui lit la mission sous verrou de ligne (`SELECT … FOR UPDATE`, et
 * `FOR UPDATE SKIP LOCKED` pour `next`), applique la `transition` du domaine,
 * écrit la mission et son événement. Deux sessions ne peuvent donc pas prendre la même mission.
 *
 * `take` et `expireDue` commencent par balayer l'échu, dans la même transaction : réservations
 * expirées libérées (événement `released`), missions non prises expirées (événement `expired`). Une
 * mission ne reste jamais bloquée en attendant le job.
 *
 * Prérequis : le store lit les faits (prérequis non terminés, vivants) sous verrou et les passe à
 * `transition` ; les règles (attente, déblocage, expiration) restent dans le domaine. Les transitions
 * appliquées par le job (balayage, déblocage) sont renvoyées, mission et événement, pour être
 * journalisées par l'appelant.
 */
import type { BatchPurgeVerdict } from '@mnemo/domain/missions/purge.ts'
import type {
  MissionCommand,
  Transition,
  TransitionError,
} from '@mnemo/domain/missions/lifecycle.ts'
import type { FoundDependency, MissionPrerequisite } from '@mnemo/domain/missions/dependencies.ts'
import type {
  DraftMission,
  InProgressMission,
  Mission,
  MissionActor,
  MissionBatch,
  MissionEvent,
  MissionFacets,
  MissionStatus,
  MissionStatusCounts,
  MissionSummary,
  Priority,
  ReadyMission,
} from '@mnemo/domain/missions/types.ts'
import type { MissionRuleViolation } from '@mnemo/domain/missions/review.ts'
import type { SessionRef } from '@mnemo/domain/sessions/session.ts'

import type { Viewer } from '../viewer.ts'

/** Filtres de `next` : la mission prête, hors attente, qui porte TOUS les tags (et le repo). */
export interface NextFilters {
  readonly tags: readonly string[]
  readonly repo: string | null
  /** Seulement les missions de ce lot ; absent ou null : tous les lots. */
  readonly batchId?: string | null
  /** Seulement les missions approuvées par un humain (`isHumanApproved`) ; absent : false. */
  readonly approvedOnly?: boolean
}

/** Une mission précise (par slug), ou la prochaine prête qui correspond aux filtres. */
export type TakeTarget = { readonly slug: string } | { readonly next: NextFilters }

/** Transition appliquée par le job (balayage, déblocage) : jamais une suppression. */
export type JobTransition = Extract<Transition, { readonly kind: 'updated' }>

export interface TakeWrite {
  readonly viewer: Viewer
  readonly target: TakeTarget
  readonly session: SessionRef
  /** sha-256 du jeton de réservation remis à la session (le jeton n'est jamais stocké). */
  readonly tokenHash: string
  readonly at: Date
}

export type TakeOutcome =
  | { readonly kind: 'taken'; readonly mission: InProgressMission; readonly event: MissionEvent }
  /** `next` : aucune mission prête ne correspond. */
  | { readonly kind: 'empty' }
  /** Slug inconnu ou hors de la portée du viewer. */
  | { readonly kind: 'not-found' }
  /** La mission existe mais ne peut pas être prise (déjà prise, à valider, en attente…). */
  | { readonly kind: 'refused'; readonly error: TransitionError }

/** Issue de la prise, et transitions du balayage fait au début de la même transaction. */
export type TakeResult = TakeOutcome & { readonly swept: readonly JobTransition[] }

/**
 * Commandes de `apply`. `take` passe par `take` (qui remet le jeton de réservation) ; `expire`,
 * `expireClaim` et `unblock` sont réservées au job. `reject` est demandé sans son fait
 * (`dependents`) : le store le compte sous verrou.
 */
export type ApplyCommand =
  | Exclude<
      MissionCommand,
      { readonly type: 'take' | 'expire' | 'expireClaim' | 'unblock' | 'reject' }
    >
  | { readonly type: 'reject'; readonly reason: string | null }

export interface ApplyWrite {
  readonly viewer: Viewer
  readonly slug: string
  readonly command: ApplyCommand
  readonly actor: MissionActor
  /** Exigé quand une session agit sur la mission qu'elle tient ; ignoré sinon. */
  readonly tokenHash: string | null
  /** `updatedAt` vu par l'humain : l'action est refusée si la mission a changé depuis. */
  readonly expectedUpdatedAt?: string
  readonly at: Date
}

export type ApplyResult =
  | {
      readonly kind: 'applied'
      readonly transition: Transition
      /** Dépendantes débloquées dans la même transaction (`complete` de leur dernier prérequis). */
      readonly unblocked: readonly JobTransition[]
    }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'refused'; readonly error: TransitionError }
  /** La session détentrice n'a pas présenté le bon jeton de réservation. */
  | { readonly kind: 'token-mismatch' }
  /** La mission a changé depuis `expectedUpdatedAt`. */
  | { readonly kind: 'conflict'; readonly updatedAt: string }

export interface PurgeBatchWrite {
  readonly viewer: Viewer
  readonly batchId: string
  /** Humain qui purge : auteur des événements `purged`. */
  readonly userId: string
  readonly at: Date
}

export type PurgeBatchResult =
  /** Missions visibles du lot supprimées ; un événement `purged` par mission, conservé. */
  | { readonly kind: 'purged'; readonly events: readonly MissionEvent[] }
  /** Aucune mission visible dans ce lot. */
  | { readonly kind: 'not-found' }
  /** Une mission du lot est encore vivante : rien n'est supprimé. */
  | {
      readonly kind: 'refused'
      readonly verdict: Extract<BatchPurgeVerdict, { readonly reason: 'batch-not-closed' }>
    }

export interface RenewWrite {
  readonly viewer: Viewer
  readonly slug: string
  readonly session: SessionRef
  readonly tokenHash: string
  readonly at: Date
}

export type RenewResult =
  | { readonly kind: 'renewed'; readonly mission: InProgressMission }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'refused'; readonly error: TransitionError }
  | { readonly kind: 'token-mismatch' }

/** Transitions du balayage, dans l'ordre : réservations libérées, puis déblocages et expirations. */
export interface SweepResult {
  readonly applied: readonly JobTransition[]
}

/** Mission citée en prérequis, trouvée et visible, avec son identifiant (écrit à la création). */
export interface FoundPrerequisite extends FoundDependency {
  readonly id: string
}

export type CreateResult =
  | { readonly kind: 'created' }
  | { readonly kind: 'slug-taken' }
  /**
   * Un prérequis a changé (statut, lot) ou disparu depuis la revue : rien n'est créé. `found` = les
   * prérequis relus sous verrou, à revoir par le domaine avant de réessayer.
   */
  | { readonly kind: 'prerequisites-changed'; readonly found: readonly FoundPrerequisite[] }

/** Filtres de la file : statuts voulus, et filtres communs aux compteurs (tags, repo, lot). */
export interface MissionQuery {
  readonly statuses: readonly MissionStatus[]
  /** La mission doit porter TOUS ces tags. */
  readonly tags: readonly string[]
  readonly repo: string | null
  readonly batchId: string | null
  /** Missions archivées (closes) : seulement les N closes le plus récemment ; null = toutes. */
  readonly archiveLimit: number | null
}

/** Bloc « Origine » d'un lot : sa plus ancienne mission visible et les compteurs du lot. */
export type MissionBatchOrigin = Omit<MissionBatch, 'batchId' | 'total'>

export interface MissionRows {
  /** Résumés (sans le prompt) des statuts voulus, par priorité puis ancienneté. */
  readonly missions: readonly MissionSummary[]
  /** Compteurs par statut, avec les seuls filtres tags / repo / lot. */
  readonly statusCounts: MissionStatusCounts
}

/** Champs modifiables (« Modifier »), déjà relus par `reviewMission`. */
export interface MissionChanges {
  readonly title: string
  readonly summary: string
  readonly prompt: string
  readonly priority: Priority
  readonly tags: readonly string[]
  readonly batchId: string | null
  readonly suspicious: boolean
}

export interface UpdateWrite {
  readonly viewer: Viewer
  readonly slug: string
  /** `updatedAt` lu par l'appelant : l'écriture est refusée s'il a changé depuis. */
  readonly expectedUpdatedAt: string
  readonly changes: MissionChanges
  readonly at: Date
}

export type UpdateResult =
  | {
      readonly kind: 'updated'
      readonly mission: DraftMission | ReadyMission
      /** Événement `edited` écrit ; null si rien n'a changé (rien n'est écrit). */
      readonly event: MissionEvent | null
    }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'conflict'; readonly updatedAt: string }
  /** Seules les missions à valider ou prêtes se modifient. */
  | { readonly kind: 'not-editable'; readonly status: MissionStatus }
  /** Changement de lot refusé (`reviewBatchChange`, liens comptés sous verrou) : rien n'est écrit. */
  | { readonly kind: 'rejected'; readonly violations: readonly MissionRuleViolation[] }

export interface MissionStore {
  /**
   * Crée la mission et ses prérequis (déjà revus par `reviewDependencies`), dans une transaction qui
   * les relit d'abord sous verrou (`FOR SHARE`) : un prérequis changé ou disparu depuis la revue
   * n'est jamais écrit.
   */
  create(
    mission: DraftMission | ReadyMission,
    event: MissionEvent,
    prerequisites?: readonly FoundPrerequisite[],
  ): Promise<CreateResult>
  /** Missions visibles du viewer parmi ces slugs (les inconnues sont absentes). */
  dependencies(viewer: Viewer, slugs: readonly string[]): Promise<readonly FoundPrerequisite[]>
  /** Prérequis d'une mission (slug, titre, statut), par ancienneté. */
  prerequisites(missionId: string): Promise<readonly MissionPrerequisite[]>
  /** Mission visible du viewer (portée), ou null. */
  findBySlug(viewer: Viewer, slug: string): Promise<Mission | null>
  /** File filtrée, avec les compteurs par statut. */
  list(viewer: Viewer, query: MissionQuery): Promise<MissionRows>
  /**
   * Tags, repos et lots des missions visibles dont le statut est dans `statuses` (l'onglet
   * affiché ; vide : aucune facette). Tags et repos : du lot si donné.
   */
  facets(
    viewer: Viewer,
    batchId: string | null,
    statuses: readonly MissionStatus[],
  ): Promise<MissionFacets>
  /** Origine d'un lot sans en charger les missions ; null si aucune n'est visible. */
  batchOrigin(viewer: Viewer, batchId: string): Promise<MissionBatchOrigin | null>
  /** Modifie une mission à valider ou prête, si personne ne l'a modifiée depuis. */
  update(write: UpdateWrite): Promise<UpdateResult>
  /** Nom de l'utilisateur, ou null s'il n'existe pas. */
  userName(userId: string): Promise<string | null>
  /** Noms de plusieurs utilisateurs en une lecture ; les inconnus sont absents. */
  userNames(userIds: readonly string[]): Promise<Readonly<Record<string, string>>>
  /** Journal du cycle de vie, dans l'ordre d'écriture. */
  events(missionId: string): Promise<readonly MissionEvent[]>

  take(write: TakeWrite): Promise<TakeResult>
  apply(write: ApplyWrite): Promise<ApplyResult>
  /**
   * Purge d'un lot clos (humain) : sous verrou des missions visibles du lot, `canPurgeBatch`, puis
   * événements `purged`, dépendances et missions supprimées. Les missions invisibles du viewer
   * restent intactes.
   */
  purgeBatch(write: PurgeBatchWrite): Promise<PurgeBatchResult>
  /** Prolonge la réservation de la session détentrice (heartbeat), sans événement. */
  renew(write: RenewWrite): Promise<RenewResult>
  /**
   * Job : libère les réservations échues, débloque les missions dont les prérequis sont terminés
   * sans déblocage, et expire les missions non prises arrivées à échéance.
   */
  expireDue(now: Date): Promise<SweepResult>
}
