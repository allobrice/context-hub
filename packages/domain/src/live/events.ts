/**
 * Messages temps réel de l'UI : le serveur signale seulement quels domaines ont changé, jamais de
 * contenu ni d'identifiant ; le client invalide alors ses requêtes.
 */
import { z } from 'zod'

export const LIVE_DOMAINS = ['contexts', 'taxonomy', 'workspaces', 'journal', 'missions'] as const

export type LiveDomain = (typeof LIVE_DOMAINS)[number]

export const LiveDomainSchema = z.enum(LIVE_DOMAINS)

export const LiveChangedSchema = z.strictObject({ domains: z.array(LiveDomainSchema).min(1) })

export type LiveChanged = z.infer<typeof LiveChangedSchema>
