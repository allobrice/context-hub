import { createRoute, type OpenAPIHono } from '@hono/zod-openapi'
import { z } from 'zod'

import {
  ApiTokenListSchema,
  ApiTokenSchema,
  CreateApiTokenInputSchema,
  IssuedApiTokenSchema,
} from '@context-hub/domain/schemas/apiTokens.ts'

import type { ApiTokenService } from '../../../application/auth/ApiTokenService.ts'
import { HUMAN_CHANNEL_REQUIRED } from '../channelPolicy.ts'
import type { AppEnv } from '../env.ts'
import { ERROR_RESPONSES, json } from '../schemas.ts'

const TAG = 'Jetons'
const IdParams = z.object({ id: z.string().min(1).max(100) })
const errors = {
  400: ERROR_RESPONSES[400],
  401: ERROR_RESPONSES[401],
  403: ERROR_RESPONSES[403],
  500: ERROR_RESPONSES[500],
}

const listRoute = createRoute({
  method: 'get',
  path: '/api/tokens',
  tags: [TAG],
  summary: 'Mes jetons d’agent (UI connectée seulement), révoqués compris',
  responses: { ...errors, 200: json(ApiTokenListSchema, 'Jetons, du plus récent au plus ancien') },
})

const issueRoute = createRoute({
  method: 'post',
  path: '/api/tokens',
  tags: [TAG],
  summary: 'Émet un jeton d’agent pour Claude Code : le jeton n’est renvoyé qu’une fois',
  request: {
    body: { content: { 'application/json': { schema: CreateApiTokenInputSchema } } },
  },
  responses: { ...errors, 201: json(IssuedApiTokenSchema, 'Jeton émis') },
})

const revokeRoute = createRoute({
  method: 'post',
  path: '/api/tokens/{id}/revoke',
  tags: [TAG],
  summary: 'Révoque un de mes jetons : refusé dès la requête suivante (MCP et REST)',
  request: { params: IdParams },
  responses: {
    ...errors,
    200: json(ApiTokenSchema, 'Jeton révoqué'),
    404: ERROR_RESPONSES[404],
  },
})

/**
 * Jetons d'agent en libre-service. Lecture comprise, réservé à l'UI connectée : un jeton d'agent ne
 * liste ni n'émet d'autres jetons (les mutations le sont déjà par `requireHumanChannel`).
 */
export function registerTokenRoutes(app: OpenAPIHono<AppEnv>, tokens: ApiTokenService): void {
  app.openapi(listRoute, async (c) => {
    if (c.var.channel !== 'ui') return c.json(HUMAN_CHANNEL_REQUIRED, 403)
    return c.json({ tokens: await tokens.list(c.var.viewer) }, 200)
  })

  app.openapi(issueRoute, async (c) =>
    c.json(await tokens.issue(c.var.viewer, c.req.valid('json')), 201),
  )

  app.openapi(revokeRoute, async (c) =>
    c.json(await tokens.revoke(c.var.viewer, c.req.valid('param').id), 200),
  )
}
