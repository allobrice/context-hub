import type {
  ApiToken,
  ApiTokenLifetime,
  ApiTokenStatus,
} from '@context-hub/domain/tokens/apiTokens.ts'

/** Jeton d'agent tel que le serveur le décrit (statut calculé à la lecture). */
export type AgentToken = ApiToken & { readonly status: ApiTokenStatus }

export interface NewAgentToken {
  readonly label: string
  readonly lifetimeDays: ApiTokenLifetime
}

/** Jeton émis : `token` n'est connu qu'à cet instant, jamais relu ensuite. */
export interface IssuedAgentToken {
  readonly token: string
  readonly apiToken: AgentToken
}

/** Jetons d'agent de l'utilisateur connecté (sessions Claude Code), en libre-service. */
export interface TokenRepository {
  list(): Promise<readonly AgentToken[]>
  issue(input: NewAgentToken): Promise<IssuedAgentToken>
  /** @throws ContextNotFoundError si le jeton n'existe pas ou n'est pas le sien */
  revoke(id: string): Promise<AgentToken>
}
