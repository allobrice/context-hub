import { z } from 'zod'

import { CollectionSchema } from './taxonomy.ts'

/** Données de navigation (sidebar). */
export const WorkspaceOverviewSchema = z
  .object({
    workspaceName: z.string(),
    currentUser: z.object({
      name: z.string(),
      /** Avatar GitHub ; null : compte jamais connecté par GitHub (initiales à la place). */
      avatarUrl: z.string().nullable(),
    }),
    contextCount: z.number().int(),
    collections: z.array(CollectionSchema).readonly(),
    scopeCounts: z.object({
      personal: z.number().int(),
      project: z.number().int(),
      team: z.number().int(),
    }),
    tagNames: z.array(z.string()).readonly(),
    mcpServer: z.object({ status: z.enum(['online', 'offline']), transport: z.string() }),
    /** Workspaces ouverts (Inactifs compris) dont l'utilisateur est membre. */
    openWorkspaceCount: z.number().int().nonnegative(),
    /** Missions à traiter (à valider, prêtes, en cours) visibles de l'utilisateur. */
    missionTodoCount: z.number().int().nonnegative(),
    /** Décisions qui attendent l'utilisateur (accueil « À traiter », SPEC-UX §1). */
    inbox: z
      .object({
        /** Missions à valider visibles de l'utilisateur. */
        toValidate: z.number().int().nonnegative(),
        /** Questions sans réponse des workspaces ouverts dont l'utilisateur est membre. */
        openQuestions: z.number().int().nonnegative(),
        /** Brouillons de l'utilisateur (contextes jamais publiés et révisions en cours). */
        myDrafts: z.number().int().nonnegative(),
      })
      .meta({ id: 'InboxCounts' }),
  })
  .meta({ id: 'WorkspaceOverview' })
