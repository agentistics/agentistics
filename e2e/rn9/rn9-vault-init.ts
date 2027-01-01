/**
 * TEST ONLY (e2e/rn9/rn9-bring.sh): the throwaway HOME of a run has no system keychain, so its vault is made with a
 * random passphrase that lives only in this process and the run's server. Refuses any HOME but the run's.
 */
import { randomBytes } from 'node:crypto'
import { askVault } from '../../packages/server/server/vault/socket'

if (!process.env.E2E_APP_HOME || process.env.HOME !== process.env.E2E_APP_HOME || process.env.AGENTISTICS_DIR !== `${process.env.E2E_APP_HOME}/.agentistics`) {
  throw new Error('run through e2e/rn9/rn9-bring.sh')
}
const r = (await askVault({ op: 'vault-init', protector: 'passphrase', passphrase: randomBytes(32).toString('base64url') }, { timeoutMs: 60_000 }))?.reply as { ok?: boolean; code?: string; sentence?: string } | undefined
if (!r?.ok) throw new Error(`vault init: ${r?.code ?? 'no service'} ${r?.sentence ?? ''}`)
console.log('throwaway vault ready (passphrase protector)')
