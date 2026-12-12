import { createNodeBackend } from '../../../../contract/src/envelope/backend-node'
import type { SealedStore } from '../identity'
import { ViewerStore } from './viewers'

export const backend = createNodeBackend()

export function memoryStore(): SealedStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  return {
    dir: '/mem', files,
    async read(f) { const v = files.get(f); return v ? new Uint8Array(v) : null },
    async write(f, _p, b) { files.set(f, new Uint8Array(b)) },
    async remove(f) { files.delete(f) },
  }
}

export const CH = 'AAAAAAAAAAAAAAAAAAAAAA'
export const WORKSPACE = 'ws-1'
export const OWNER = 'user-owner'

export async function machineSetup() {
  const key = await backend.generateKeypair()
  const identity = { machineId: 'machine-1', workspaceId: WORKSPACE, envelopePublicKey: key.publicKey, envelopePrivateKey: key.privateKey }
  const viewers = new ViewerStore(memoryStore())
  return { identity, viewers }
}
