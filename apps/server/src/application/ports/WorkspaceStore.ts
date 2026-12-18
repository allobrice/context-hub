/**
 * Persistance des Workspaces. Les invariants de concurrence vivent ICI, dans une transaction
 * d'écriture verrouillée dès son début (`SELECT … FOR UPDATE`) :
 * - `seq` attribué depuis `workspaces.next_seq` dans la transaction de l'insertion (sans trou) ;
 * - claims : purge des expirés, vérification du chevauchement et insertion dans une seule transaction.
 */
import type { WorkspaceDeleteVerdict } from '@mnemo/domain/workspaces/delete.ts'
import type {
  Claim,
  EntryCounts,
  EntryKind,
  Participant,
  SystemSource,
  Workspace,
  WorkspaceEntry,
  WorkspaceMember,
} from '@mnemo/domain/workspaces/types.ts'

import type { SessionKey } from '../sessionKey.ts'
import type { UserId } from '../viewer.ts'

/** Auteur d'une entrée à écrire (le nom de l'utilisateur est joint à la lecture). */
export type NewEntryAuthor = SessionKey | { readonly system: SystemSource }

/** Entrée à écrire, déjà scannée (secrets masqués). */
export interface NewEntry {
  readonly kind: EntryKind
  readonly body: string
  readonly files: readonly string[]
  readonly author: NewEntryAuthor
  readonly redactions: number
  readonly suspicious: boolean
  /** `seq` de la question (même workspace) à laquelle l'entrée répond, déjà vérifiée (`reviewReply`). */
  readonly replyTo?: number | null
}

export interface WorkspaceRecord {
  readonly workspace: Workspace
  readonly createdByName: string
  readonly closedByName: string | null
  /** Un webhook Teams est enregistré (le chiffré ne se lit que par `notifyWebhookOf`). */
  readonly notifyWebhookConfigured: boolean
}

export interface WorkspaceListRow {
  readonly workspace: Workspace
  /** `lastSeenAt` de chaque participant (l'activité est dérivée avec l'horloge). */
  readonly participantsLastSeen: readonly string[]
  readonly activeClaimCount: number
}

export interface CreateWorkspaceWrite {
  readonly workspace: Workspace
  readonly creator: UserId
  /** Entrée `system/lifecycle` de création (#1). */
  readonly entry: NewEntry
  /** URL du webhook Teams, déjà chiffrée ; null : aucun. */
  readonly notifyWebhookEncrypted: string | null
}

export interface EntryQuery {
  /** Entrées de `seq` ≥ `since` (ordre croissant). */
  readonly since?: number
  /** Entrées de `seq` < `before`, les plus récentes d'abord retenues (rendues en ordre croissant). */
  readonly before?: number
  readonly limit: number
}

export interface EntrySlice {
  readonly entries: readonly WorkspaceEntry[]
  readonly hasMore: boolean
}

/** Activité d'une session qui accompagne une écriture : participant rafraîchi, claims prolongés. */
export interface SessionActivity {
  readonly session: SessionKey
  readonly at: Date
}

export type AppendResult =
  { readonly kind: 'appended'; readonly entry: WorkspaceEntry } | { readonly kind: 'closed' }

export interface AcquireClaimWrite {
  readonly workspaceId: string
  readonly id: string
  readonly session: SessionKey
  readonly repo: string
  readonly area: string
  readonly ttlMinutes: number
  readonly at: Date
  /** Entrée système annonçant la réservation. */
  readonly announce: (claim: Claim) => NewEntry
  /** Entrée système pour chaque claim expiré purgé au passage. */
  readonly expired: (claim: Claim) => NewEntry
}

export type AcquireClaimResult =
  /** `renewed` : la session tenait déjà exactement cette zone, son échéance est repoussée. */
  | { readonly kind: 'acquired' | 'renewed'; readonly claim: Claim }
  | { readonly kind: 'conflict'; readonly claim: Claim }
  | { readonly kind: 'closed' }

export interface ReleaseClaimWrite {
  readonly workspaceId: string
  readonly claimId: string
  /** Détenteur attendu ; null = libération forcée par un humain (UI). */
  readonly holder: SessionKey | null
  readonly at: Date
  readonly announce: (claim: Claim) => NewEntry
}

export type ReleaseClaimResult =
  | { readonly kind: 'released'; readonly claim: Claim; readonly entry: WorkspaceEntry }
  | { readonly kind: 'not-found' | 'not-holder' | 'closed' }

export type DeleteWorkspaceResult =
  /** Workspace et tout ce qui le référence supprimés ; missions closes détachées. */
  | { readonly kind: 'deleted' }
  | { readonly kind: 'not-found' }
  /** Ouvert, ou une mission vivante y est rattachée : rien n'est supprimé. */
  | {
      readonly kind: 'refused'
      readonly verdict: Extract<WorkspaceDeleteVerdict, { readonly ok: false }>
    }

export interface TouchResult {
  readonly participant: Participant
  readonly extendedClaims: number
}

export interface WorkspaceStore {
  findBySlug(slug: string): Promise<WorkspaceRecord | null>
  findById(workspaceId: string): Promise<WorkspaceRecord | null>
  isMember(workspaceId: string, userId: UserId): Promise<boolean>
  /** Identifiants des membres (pour les notifications). */
  memberIds(workspaceId: string): Promise<readonly UserId[]>
  listMembers(workspaceId: string): Promise<readonly WorkspaceMember[]>
  /** Workspaces dont l'utilisateur est membre, par dernière activité décroissante. */
  listForMember(userId: UserId, now: Date): Promise<readonly WorkspaceListRow[]>
  /** Nom de l'utilisateur, ou null s'il n'existe pas. */
  userName(userId: string): Promise<string | null>

  /** @returns false si le slug est déjà pris. */
  create(write: CreateWorkspaceWrite): Promise<boolean>
  /** URL chiffrée du webhook Teams, ou null. */
  notifyWebhookOf(workspaceId: string): Promise<string | null>
  /** Enregistre (déjà chiffrée) ou retire (null) le webhook d'un workspace OUVERT. */
  setNotifyWebhook(
    workspaceId: string,
    encrypted: string | null,
  ): Promise<'updated' | 'closed' | 'not-found'>
  /** Webhooks Teams enregistrés (chiffrés), ouverts ou fermés : rechiffrement après rotation de clé. */
  listNotifyWebhooks(): Promise<
    readonly { readonly workspaceId: string; readonly encrypted: string }[]
  >
  /**
   * Remplace le chiffré s'il n'a pas changé entre-temps (`expected`) : un réglage concurrent l'emporte.
   * @returns faux si le webhook a changé ou disparu
   */
  replaceNotifyWebhook(workspaceId: string, expected: string, next: string): Promise<boolean>
  /** Idempotent : un membre déjà présent garde son rôle. */
  addMember(workspaceId: string, userId: UserId, at: Date): Promise<void>
  /** Ferme (claims supprimés, entrée `lifecycle`) ; null s'il était déjà fermé. */
  close(
    workspaceId: string,
    by: UserId | null,
    at: Date,
    entry: NewEntry,
  ): Promise<WorkspaceEntry | null>
  /**
   * Supprime un workspace fermé (action humaine) : sous verrou de sa ligne, `canDeleteWorkspace`,
   * puis entrées, claims, participants, membres, contextes liés et le workspace ; les missions
   * closes rattachées sont détachées (`workspace_id = null`).
   */
  delete(workspaceId: string): Promise<DeleteWorkspaceResult>
  /** Workspaces ouverts sans activité depuis `before` (fermeture automatique). */
  listIdleOpen(before: Date): Promise<readonly Workspace[]>

  /** Ajoute une entrée (seq attribué dans la transaction) ; refusée si le workspace est fermé. */
  appendEntry(
    workspaceId: string,
    entry: NewEntry,
    at: Date,
    activity: SessionActivity | null,
  ): Promise<AppendResult>
  readEntries(workspaceId: string, query: EntryQuery): Promise<EntrySlice>
  /** Dernières entrées d'un type (ou de tous), ordre croissant. */
  latestEntries(
    workspaceId: string,
    kind: EntryKind | null,
    limit: number,
  ): Promise<readonly WorkspaceEntry[]>
  entryCounts(workspaceId: string): Promise<EntryCounts>
  /** Type de l'entrée `seq` de CE workspace, ou null si elle n'existe pas (entrées immuables). */
  entryKind(workspaceId: string, seq: number): Promise<EntryKind | null>
  /**
   * Questions ouvertes (entrées `question` sans entrée qui y réponde par `replyTo`) de ces
   * workspaces, par workspace puis `seq` croissant. Seules les ouvertes sont lues : les résolues se
   * déduisent des compteurs (`entryCounts`).
   */
  openQuestionsIn(workspaceIds: readonly string[]): Promise<readonly WorkspaceEntry[]>
  /** Nombre de questions ouvertes de ces workspaces (compteur de la navigation), sans les lire. */
  countOpenQuestions(workspaceIds: readonly string[]): Promise<number>

  acquireClaim(write: AcquireClaimWrite): Promise<AcquireClaimResult>
  releaseClaim(write: ReleaseClaimWrite): Promise<ReleaseClaimResult>
  /** Claims non expirés à `now`. */
  activeClaims(workspaceId: string, now: Date): Promise<readonly Claim[]>
  /** Claims non expirés d'un repo, hors ceux de la session (pour `checkWrite`). */
  opposableClaims(
    workspaceId: string,
    repo: string,
    except: Pick<SessionKey, 'userId' | 'sessionLabel'>,
    now: Date,
  ): Promise<readonly Claim[]>
  /** Purge les claims expirés de tous les workspaces, avec une entrée système chacun. */
  purgeExpiredClaims(now: Date, expired: (claim: Claim) => NewEntry): Promise<number>

  /**
   * Crée ou rafraîchit le participant (`lastSeenAt`, repo, curseur s'il est fourni) et prolonge les
   * claims de la session.
   */
  touchParticipant(
    workspaceId: string,
    session: SessionKey,
    at: Date,
    cursor: number | null,
  ): Promise<TouchResult>
  participants(workspaceId: string): Promise<readonly Participant[]>
}
