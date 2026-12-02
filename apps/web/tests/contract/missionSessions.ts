/**
 * Une session Claude Code (plugin) contre le serveur réel, pour la suite de contrat : prise par
 * l'API REST (`POST /api/missions/take`, comme le plugin) et fin par l'outil MCP `mission_complete`
 * (la seule voie du serveur). Client MCP minimal en JSON-RPC sur HTTP (protocole 2025, session
 * `Mcp-Session-Id`) : le front ne dépend pas du SDK MCP.
 */
import type { MissionSessions } from '../../src/test/contract/servicesContract.ts'
import { createApiClient, unwrap } from '../../src/infrastructure/http/apiClient.ts'

const SESSION = 'contrat-1'
const PROTOCOL_VERSION = '2025-06-18'

interface JsonRpcResponse {
  readonly result?: { readonly isError?: boolean; readonly content?: unknown }
  readonly error?: { readonly message: string }
}

function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  return typeof value === 'object' && value !== null && ('result' in value || 'error' in value)
}

/** Corps d'une réponse MCP : JSON, ou flux SSE dont on lit le premier message `data:`. */
async function readMessage(response: Response): Promise<JsonRpcResponse> {
  const text = await response.text()
  if (!response.ok) throw new Error(`MCP ${String(response.status)} : ${text}`)
  const payload = response.headers.get('content-type')?.includes('text/event-stream')
    ? text
        .split('\n')
        .find((line) => line.startsWith('data:'))
        ?.slice('data:'.length)
    : text
  const message: unknown = JSON.parse(payload ?? 'null')
  if (!isJsonRpcResponse(message)) throw new Error(`Réponse MCP inattendue : ${text}`)
  if (message.error !== undefined) throw new Error(`Erreur MCP : ${message.error.message}`)
  return message
}

/** Appelle un outil MCP dans une session ouverte pour l'occasion, puis la ferme. */
async function callTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const url = `${baseUrl}/mcp`
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) })

  const opened = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'contrat-web', version: '0' },
    },
  })
  await readMessage(opened)
  const sessionId = opened.headers.get('mcp-session-id')
  if (sessionId === null) throw new Error('MCP : pas de Mcp-Session-Id')
  const session = { 'Mcp-Session-Id': sessionId, 'Mcp-Protocol-Version': PROTOCOL_VERSION }
  try {
    const initialized = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)
    await initialized.text()
    const called = await post(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
      session,
    )
    const { result } = await readMessage(called)
    if (result?.isError === true) {
      throw new Error(`Outil ${name} en erreur : ${JSON.stringify(result.content)}`)
    }
  } finally {
    await fetch(url, { method: 'DELETE', headers: { ...headers, ...session } })
  }
}

export function createHttpMissionSessions(baseUrl: string, token: string): MissionSessions {
  const api = createApiClient({ baseUrl, headers: { Authorization: `Bearer ${token}` } })
  return {
    async take(slug) {
      const { taken } = await unwrap(
        api.POST('/api/missions/take', { body: { session: SESSION, repo: null, slug } }),
      )
      if (taken === null) throw new Error(`Mission non prise : ${slug}`)
      return taken.token
    },
    complete: (slug, reservation) =>
      callTool(baseUrl, token, 'mission_complete', {
        slug,
        session: SESSION,
        token: reservation,
        summary: 'Fait par le contrat',
        acceptanceMet: true,
      }),
  }
}
