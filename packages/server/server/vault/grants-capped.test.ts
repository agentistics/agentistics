/** The Cloud vault client reads names and use answers through a byte ceiling: over it the call fails closed, nothing is parsed or stored. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PATHS } from '@agentistics/contract'
import { loadOrCreateIdentity, saveCredential, type SealedStore } from '../cloud/identity'
import { machineVaultCloud, VAULT_REPLY_MAX } from './grants'

function memoryStore(): SealedStore {
  const files = new Map<string, Uint8Array>()
  return {
    dir: 'memory:capped', 
    async read(f) { const b = files.get(f); return b ? new Uint8Array(b) : null },
    async write(f, _purpose, b) { files.set(f, new Uint8Array(b)) },
    async remove(f) { files.delete(f) },
  }
}

let server: ReturnType<typeof Bun.serve>
let mode: 'small' | 'big' = 'small'
/** Bytes the slow use stream had served — the cap must make the client stop reading long before it ends. */
let useSent = 0
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === PATHS.token) return Response.json({ access_token: 't', token_type: 'DPoP', expires_in: 900 })
      if (mode === 'big' && path === PATHS.vaultUse) {
        const chunk = new TextEncoder().encode('x'.repeat(64 * 1024))
        useSent = 0
        return new Response(new ReadableStream({
          async pull(c) { if (useSent > 8 * 1024 * 1024) return c.close(); await Bun.sleep(5); useSent += chunk.byteLength; c.enqueue(chunk) },
        }))
      }
      if (mode === 'big') return new Response(JSON.stringify({ keys: [], pad: 'x'.repeat(4 * 1024 * 1024) }))
      return Response.json({ keys: [] })
    },
  })
})
afterAll(() => { server.stop(true) })

async function client() {
  const store = memoryStore()
  await loadOrCreateIdentity(store)
  await saveCredential(store, { cloudUrl: `http://127.0.0.1:${server.port}`, machineId: 'm1', workspaceId: 'w1', refreshToken: 'r' })
  return machineVaultCloud({ store })
}
const ask = { sessionId: 's1', grantId: 'vgr_' + '0'.repeat(32), keyId: 'vk_x' }

describe('machineVaultCloud: capped Cloud bodies', () => {
  test('a names answer under the ceiling still parses', async () => {
    mode = 'small'
    expect(await (await client()).names()).toMatchObject({ ok: true, state: 'cloud', keys: [] })
  })

  test('a 4 MiB names answer is refused: unavailable, no names reported', async () => {
    mode = 'big'
    expect(await (await client()).names()).toEqual({ ok: false, code: 'names-unavailable' })
  })

  test('a 4 MiB use delivery is refused: unavailable, no value and no lease', async () => {
    mode = 'big'
    const c = await client()
    const r = await c.use!(ask)
    expect(r).toMatchObject({ ok: false, code: 'unavailable' })
    expect(r).not.toHaveProperty('value')
    expect(useSent).toBeLessThan(4 * 1024 * 1024)
  })
})
