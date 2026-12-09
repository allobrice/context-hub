import type {
  AgentToken,
  IssuedAgentToken,
  NewAgentToken,
  TokenRepository,
} from '../../application/ports/TokenRepository.ts'
import { unwrap, type ApiClient } from './apiClient.ts'

export class HttpTokenRepository implements TokenRepository {
  constructor(private readonly api: ApiClient) {}

  async list(): Promise<readonly AgentToken[]> {
    return (await unwrap(this.api.GET('/api/tokens'))).tokens
  }

  issue(input: NewAgentToken): Promise<IssuedAgentToken> {
    return unwrap(this.api.POST('/api/tokens', { body: input }))
  }

  revoke(id: string): Promise<AgentToken> {
    return unwrap(this.api.POST('/api/tokens/{id}/revoke', { params: { path: { id } } }))
  }
}
