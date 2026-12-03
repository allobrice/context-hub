import { createServer, type Server } from 'node:http'

import { describe, expect, it } from 'vitest'

import { closeHttpServer } from './shutdown.ts'

function portOf(server: Server): number {
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Port inconnu')
  return address.port
}

describe('closeHttpServer', () => {
  it('laisse une requête en cours se terminer avant de résoudre', async () => {
    let release: (() => void) | undefined
    const server = createServer((_request, response) => {
      release = () => response.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = portOf(server)
    const pending = fetch(`http://127.0.0.1:${String(port)}`).then((r) => r.text())
    await expect.poll(() => release).toBeDefined()
    let closed = false
    const closing = closeHttpServer(server, 5000).then(() => {
      closed = true
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(closed).toBe(false)
    release?.()
    expect(await pending).toBe('ok')
    await closing
    expect(closed).toBe(true)
  })

  it('coupe les connexions restantes passé le délai', async () => {
    const server = createServer(() => undefined)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = portOf(server)
    const pending = fetch(`http://127.0.0.1:${String(port)}`).catch(() => 'reset')
    await new Promise((resolve) => setTimeout(resolve, 50))
    await closeHttpServer(server, 50)
    expect(await pending).toBe('reset')
  })
})
