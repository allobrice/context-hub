import { z } from 'zod'

import {
  API_TOKEN_LABEL_MAX_LENGTH,
  API_TOKEN_LIFETIMES,
  DEFAULT_API_TOKEN_LIFETIME,
} from '../tokens/apiTokens.ts'

const isoDate = z.string().meta({ description: 'Date ISO 8601' })

export const ApiTokenStatusSchema = z.enum(['active', 'expired', 'revoked']).meta({
  id: 'ApiTokenStatus',
})

/** Métadonnées d'un jeton d'agent : jamais le jeton ni son hash. */
export const ApiTokenSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    createdAt: isoDate,
    lastUsedAt: isoDate.nullable(),
    expiresAt: isoDate.nullable(),
    revokedAt: isoDate.nullable(),
    status: ApiTokenStatusSchema,
  })
  .meta({ id: 'ApiToken' })

export const ApiTokenListSchema = z
  .object({ tokens: z.array(ApiTokenSchema).readonly() })
  .meta({ id: 'ApiTokenList' })

export const CreateApiTokenInputSchema = z
  .object({
    label: z.string().trim().min(1).max(API_TOKEN_LABEL_MAX_LENGTH),
    /** Durée de validité en jours (30, 90, 365) ; null : sans expiration. */
    lifetimeDays: z
      .union(
        API_TOKEN_LIFETIMES.map((lifetime) => (lifetime === null ? z.null() : z.literal(lifetime))),
      )
      .default(DEFAULT_API_TOKEN_LIFETIME),
  })
  .meta({ id: 'CreateApiTokenInput' })

/** Jeton émis : `token` n'est renvoyé qu'ici, une seule fois. */
export const IssuedApiTokenSchema = z
  .object({
    token: z.string().meta({ description: 'Jeton à copier maintenant : il ne sera plus affiché.' }),
    apiToken: ApiTokenSchema,
  })
  .meta({ id: 'IssuedApiToken' })
