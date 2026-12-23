/**
 * Schémas Zod des Missions (SPEC §8.1), partagés par la validation REST et MCP et l'OpenAPI. Alignés
 * sur les types du domaine par `missions.test.ts`. Les tailles des textes libres sont bornées
 * largement ici (protection du transport) ; les règles métier (gabarit, scan, limites de la SPEC)
 * sont rejouées par `reviewMission` et donnent un 422 détaillé.
 */
import { z } from 'zod'

import {
  DELIVERABLE_KINDS,
  MISSION_BATCH_FACET_LIMIT,
  MISSION_BATCH_ID_MAX_LENGTH,
  MISSION_BATCH_ID_PATTERN,
  MISSION_EVENT_TYPES,
  MISSION_MAX_DEPENDENCIES,
  MISSION_MAX_FILES,
  MISSION_MAX_TAGS,
  MISSION_ORIGIN_LABEL_MAX_LENGTH,
  MISSION_QUEUE_FILTERS,
  MISSION_REASON_MAX_LENGTH,
  MISSION_STATUSES,
  PRIORITIES,
} from '../missions/types.ts'
import { REPO_PATH_MAX_LENGTH } from '../shared/repo.ts'
import { orNull, ScopeSchema } from './context.ts'
import { RepoSchema, SessionLabelSchema, SessionRefSchema } from './sessions.ts'
import { WorkspaceSlugSchema } from './workspaces.ts'

export const MissionStatusSchema = z.enum(MISSION_STATUSES).meta({ id: 'MissionStatus' })
export const PrioritySchema = z.enum(PRIORITIES).meta({ id: 'Priority' })

export const MissionOriginSchema = z
  .object({
    label: z.string(),
    batchId: z.string().nullable(),
    session: orNull(SessionRefSchema),
    createdBy: z.string(),
  })
  .meta({ id: 'MissionOrigin' })

export const CodeRefSchema = z
  .object({ repo: z.string(), commit: z.string(), files: z.array(z.string()).readonly() })
  .meta({ id: 'CodeRef' })

export const FreshnessSchema = z
  .object({
    checkedAt: z.string(),
    changedFiles: z.array(z.string()).readonly(),
    checkedBy: SessionRefSchema,
  })
  .meta({ id: 'Freshness' })

export const ValidationSchema = z
  .object({ by: z.string(), at: z.string() })
  .meta({ id: 'MissionValidation' })

export const MissionClaimSchema = z
  .object({ session: SessionRefSchema, acquiredAt: z.string(), expiresAt: z.string() })
  .meta({ id: 'MissionClaim' })

export const DeliverableSchema = z
  .object({ kind: z.enum(DELIVERABLE_KINDS), ref: z.string().max(500) })
  .meta({ id: 'Deliverable' })

export const MetricSchema = z
  .object({ name: z.string(), before: z.string(), after: z.string() })
  .meta({ id: 'Metric' })

export const MissionResultSchema = z
  .object({
    summary: z.string(),
    deliverables: z.array(DeliverableSchema).readonly(),
    metrics: z.array(MetricSchema).readonly(),
    acceptanceMet: z.boolean(),
  })
  .meta({ id: 'MissionResult' })

export const MissionPrerequisiteSchema = z
  .object({ slug: z.string(), title: z.string(), status: MissionStatusSchema })
  .meta({ id: 'MissionPrerequisite' })

/**
 * Forme plate de la SPEC : les champs propres à un statut sont `null` dans les autres. S'y ajoutent
 * les faits dérivés (`dependsOn`, `waiting`, `humanApproved`), calculés à la lecture.
 */
export const MissionSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    summary: z.string(),
    prompt: z.string(),
    priority: PrioritySchema,
    tags: z.array(z.string()).readonly(),
    scope: ScopeSchema,
    status: MissionStatusSchema,
    origin: MissionOriginSchema,
    codeRef: CodeRefSchema,
    freshness: orNull(FreshnessSchema),
    linkedContextIds: z.array(z.string()).readonly(),
    workspaceId: z.string().nullable(),
    suspicious: z
      .boolean()
      .meta({ description: 'Instruction suspecte conservée (création humaine).' }),
    validation: orNull(ValidationSchema),
    claim: orNull(MissionClaimSchema),
    result: orNull(MissionResultSchema),
    dropReason: z.string().nullable(),
    createdAt: z.string(),
    batchedAt: z.string().nullable().meta({
      description:
        'Entrée dans le lot courant après un changement de lot ; null : créée dans son lot, ou hors lot.',
    }),
    expiresAt: z.string(),
    closedAt: z.string().nullable(),
    updatedAt: z.string(),
    dependsOn: z.array(MissionPrerequisiteSchema).readonly().meta({
      description: 'Prérequis : missions du même lot que celle-ci attend.',
    }),
    waiting: z.boolean().meta({
      description: 'En attente : prête, avec au moins un prérequis non terminé (pas un statut).',
    }),
    humanApproved: z.boolean().meta({
      description: 'Validée ou créée par un humain : déroulable sans nouvel accord.',
    }),
  })
  .meta({ id: 'Mission' })

export const MissionEventActorSchema = z
  .union([
    SessionRefSchema,
    z.object({ userId: z.string() }),
    z.object({ system: z.literal('job') }),
  ])
  .meta({ id: 'MissionEventActor' })

export const MissionEventSchema = z
  .object({
    missionId: z.string(),
    missionSlug: z.string(),
    missionTitle: z.string(),
    at: z.string(),
    actor: MissionEventActorSchema,
    type: z.enum(MISSION_EVENT_TYPES),
    detail: z.string().nullable(),
  })
  .meta({ id: 'MissionEvent' })

// ── Vues de l'API ────────────────────────────────────────────────────────────

const statusCounts = z.object(
  Object.fromEntries(MISSION_STATUSES.map((status) => [status, z.number().int()])),
)

export const MissionQueueFilterSchema = z.enum(MISSION_QUEUE_FILTERS).meta({
  id: 'MissionQueueFilter',
  description:
    'todo : à valider, prêtes et en cours ; in_progress : en cours ; archived : terminées, abandonnées et expirées.',
})

export const MissionSummarySchema = MissionSchema.omit({ prompt: true }).meta({
  id: 'MissionSummary',
})

export const MissionBatchFacetSchema = z
  .object({
    batchId: z.string(),
    label: z.string().meta({
      description: "Libellé d'origine de la plus ancienne mission du lot : donnée non fiable.",
    }),
  })
  .meta({ id: 'MissionBatchFacet' })

export const MissionListSchema = z
  .object({
    items: z.array(MissionSummarySchema).readonly(),
    counts: z.object(
      Object.fromEntries(MISSION_QUEUE_FILTERS.map((filter) => [filter, z.number().int()])),
    ),
    facets: z
      .object({
        tags: z.array(z.string()).readonly(),
        repos: z.array(z.string()).readonly(),
        batches: z.array(MissionBatchFacetSchema).max(MISSION_BATCH_FACET_LIMIT).readonly(),
      })
      .meta({
        id: 'MissionFacets',
        description:
          'Valeurs des menus de la file. Tags et Repo : toutes les missions visibles (du lot). ' +
          'Lot : les lots de toutes les missions visibles, quels que soient les filtres, ' +
          `au plus ${String(MISSION_BATCH_FACET_LIMIT)}, du plus récemment créé au plus ancien ` +
          '(création de sa dernière mission), puis par identifiant.',
      }),
  })
  .meta({ id: 'MissionList' })

export const MissionLinkedContextSchema = z
  .object({ id: z.string(), slug: z.string(), title: z.string(), version: z.number().int() })
  .meta({ id: 'MissionLinkedContext' })

export const MissionDetailSchema = z
  .object({
    mission: MissionSchema,
    promptTokens: z.number().int(),
    linkedContexts: z.array(MissionLinkedContextSchema).readonly(),
    events: z.array(MissionEventSchema).readonly(),
    userNames: z.record(z.string(), z.string()).meta({
      description: 'Nom affiché par identifiant d’utilisateur cité (auteur, validation, acteurs).',
    }),
  })
  .meta({ id: 'MissionDetail' })

export const MissionBatchSchema = z
  .object({
    batchId: z.string(),
    label: z.string(),
    session: orNull(SessionRefSchema),
    repo: z.string(),
    commit: z.string(),
    createdAt: z.string(),
    counts: statusCounts,
    total: z.number().int(),
  })
  .meta({ id: 'MissionBatch' })

/** Résultat de la purge d'un lot clos : nombre de missions supprimées (l'historique reste). */
export const MissionBatchPurgeSchema = z
  .object({ batchId: z.string(), purged: z.number().int() })
  .meta({ id: 'MissionBatchPurge' })

// ── Entrées ──────────────────────────────────────────────────────────────────

/** Borne de transport d'un texte libre (la règle métier est plus stricte, voir `reviewMission`). */
const text = (max: number) => z.string().max(max)
const PROMPT_TRANSPORT_MAX = 20_000

/**
 * Bornes de TRANSPORT des champs d'une mission écrite (REST et MCP `mission_create`), déclarées une
 * seule fois. Larges à dessein : `reviewMission` applique ensuite les règles fines (titre ≤ 120,
 * prompt ≤ 8 000, 10 tags…) avec une erreur explicite (422 `MISSION_RULE`) plutôt qu'un 400.
 */
export const MissionInputFields = {
  title: text(500),
  summary: text(1_000),
  prompt: text(PROMPT_TRANSPORT_MAX),
  tags: z.array(text(60)).max(MISSION_MAX_TAGS * 2),
  team: z.string().min(1).max(80),
  originLabel: text(MISSION_ORIGIN_LABEL_MAX_LENGTH),
  commit: z.string().min(1).max(40),
  files: z.array(text(REPO_PATH_MAX_LENGTH)).max(MISSION_MAX_FILES * 2),
  linkedContextIds: z.array(z.string().max(100)).max(10),
} as const

export const MissionSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .meta({ description: 'Minuscules, chiffres et tirets, ex. « perf-lcp-carrousel ».' })

export const BatchIdSchema = z
  .string()
  .min(1)
  .max(MISSION_BATCH_ID_MAX_LENGTH)
  .regex(MISSION_BATCH_ID_PATTERN)
  .meta({
    description: 'Lot : les missions d’une même analyse, ex. « audit-perf-home-2026-11-25 ».',
  })

/** Portée d'une nouvelle mission : `personal` est toujours attribuée à son auteur. */
export const MissionScopeInputSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('personal') }),
    z.object({ kind: z.literal('team'), team: MissionInputFields.team }),
    z.object({ kind: z.literal('project'), repo: RepoSchema }),
  ])
  .meta({ id: 'MissionScopeInput' })

export const CodeRefInputSchema = z
  .object({
    repo: RepoSchema,
    commit: MissionInputFields.commit,
    files: MissionInputFields.files.default([]),
  })
  .meta({ id: 'CodeRefInput' })

export const CreateMissionInputSchema = z
  .object({
    title: MissionInputFields.title,
    summary: MissionInputFields.summary,
    prompt: MissionInputFields.prompt.meta({
      description:
        'Markdown autonome : Objectif, Constat, Fichiers, À faire, Critères d’acceptation.',
    }),
    priority: PrioritySchema.default('P2'),
    tags: MissionInputFields.tags.default([]),
    scope: MissionScopeInputSchema,
    origin: z.object({
      label: MissionInputFields.originLabel,
      batchId: BatchIdSchema.nullable().default(null),
    }),
    codeRef: CodeRefInputSchema,
    linkedContextIds: MissionInputFields.linkedContextIds.default([]),
    dependsOn: z
      .array(MissionSlugSchema)
      .max(MISSION_MAX_DEPENDENCIES * 2)
      .default([])
      .meta({
        description: 'Prérequis : slugs de missions existantes du même lot (`origin.batchId`).',
      }),
    workspace: WorkspaceSlugSchema.nullable().default(null).meta({
      description: 'Workspace de la feature : son journal suit le cycle de vie de la mission.',
    }),
  })
  .meta({ id: 'CreateMissionInput' })

export const UpdateMissionInputSchema = z
  .object({
    title: MissionInputFields.title.optional(),
    summary: MissionInputFields.summary.optional(),
    prompt: MissionInputFields.prompt.optional(),
    priority: PrioritySchema.optional(),
    tags: MissionInputFields.tags.optional(),
    batchId: BatchIdSchema.nullable().optional().meta({
      description:
        'Lot, ou null pour l’en sortir ; absent : inchangé. 422 `batch-locked` si la mission a des prérequis ou des dépendantes.',
    }),
    expectedUpdatedAt: z.string().meta({
      description: '`updatedAt` lu : 409 MISSION_CONFLICT si la mission a changé depuis.',
    }),
  })
  .meta({ id: 'UpdateMissionInput' })

export const RejectMissionInputSchema = z
  .object({ reason: text(MISSION_REASON_MAX_LENGTH).nullable().default(null) })
  .meta({ id: 'RejectMissionInput' })

const expectedUpdatedAt = z.string().max(40).optional().meta({
  description:
    '`updatedAt` de la mission affichée : 409 MISSION_CONFLICT si elle a changé depuis (facultatif).',
})

/** Action humaine (valider, libérer) : garde facultative contre une mission modifiée entre-temps. */
export const MissionActionInputSchema = z
  .object({ expectedUpdatedAt })
  .meta({ id: 'MissionActionInput' })

/**
 * Libération : l'UI n'envoie que la garde `expectedUpdatedAt` ; une session (jeton d'agent) prouve
 * qu'elle tient la mission par `session` et `token` (ceux de `take`).
 */
export const ReleaseMissionInputSchema = z
  .object({
    expectedUpdatedAt,
    session: SessionLabelSchema.optional(),
    repo: RepoSchema.nullable().optional(),
    token: z.string().min(1).max(200).optional(),
  })
  .meta({ id: 'ReleaseMissionInput' })

export const DropMissionInputSchema = z
  .object({ reason: z.string().min(1).max(MISSION_REASON_MAX_LENGTH), expectedUpdatedAt })
  .meta({ id: 'DropMissionInput' })

/** Session qui agit sur une mission qu'elle tient : label, repo et jeton remis par `take`. */
export const MissionSessionInputSchema = z
  .object({
    session: SessionLabelSchema,
    repo: RepoSchema.nullable().default(null),
    token: z.string().min(1).max(200).meta({ description: 'Jeton de réservation remis par take.' }),
  })
  .meta({ id: 'MissionSessionInput' })

export const MissionResultInputSchema = z
  .object({
    summary: z.string().min(1).max(4_000),
    deliverables: z.array(DeliverableSchema).max(20).default([]),
    metrics: z
      .array(
        z.object({
          name: z.string().min(1).max(100),
          before: z.string().max(100),
          after: z.string().max(100),
        }),
      )
      .max(20)
      .default([]),
    acceptanceMet: z.boolean(),
  })
  .meta({ id: 'MissionResultInput' })

/**
 * Tags d'un filtre de file ou de `next` : la mission doit les porter tous. Borné comme une mission
 * (`MISSION_MAX_TAGS`, 60 caractères) : chaque tag ajoute une sous-requête au filtre.
 */
export const MissionTagFilterSchema = z.array(z.string().min(1).max(60)).max(MISSION_MAX_TAGS)

export const SLUG_OR_NEXT_MESSAGE = '`slug` ou `next`, pas les deux : les filtres seraient ignorés'

/** Prise : une mission précise OU la prochaine filtrée ; les deux ensemble ignoreraient les filtres. */
export function slugOrNext(input: { readonly slug?: unknown; readonly next?: unknown }): boolean {
  return input.slug === undefined || input.next === undefined
}

export const TakeMissionInputSchema = z
  .object({
    session: SessionLabelSchema,
    repo: RepoSchema.nullable().default(null),
    slug: MissionSlugSchema.optional().meta({ description: 'Mission précise ; absente : `next`.' }),
    next: z
      .object({
        tags: MissionTagFilterSchema.default([]),
        repo: RepoSchema.nullable().default(null),
        batch: BatchIdSchema.nullable().default(null).meta({ description: 'Seulement ce lot.' }),
        approvedOnly: z.boolean().default(false).meta({
          description: 'Seulement une mission validée ou créée par un humain.',
        }),
      })
      .optional()
      .meta({
        description: 'Prochaine mission prête portant tous ces tags (et ce repo, ce lot).',
      }),
  })
  .refine(slugOrNext, { message: SLUG_OR_NEXT_MESSAGE, path: ['next'] })
  .meta({ id: 'TakeMissionInput' })

/** Mission prise : jeton de réservation (à présenter pour agir), estimation et contextes liés. */
export const TakenMissionSchema = z
  .object({
    mission: MissionSchema,
    token: z.string(),
    promptTokens: z.number().int(),
    linkedContexts: z.array(MissionLinkedContextSchema).readonly(),
  })
  .meta({ id: 'TakenMission' })

export const TakeMissionResultSchema = z
  .object({
    taken: orNull(TakenMissionSchema).meta({
      description: 'null : aucune mission prête (`next`).',
    }),
  })
  .meta({ id: 'TakeMissionResult' })
