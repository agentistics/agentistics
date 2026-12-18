// `finishRekey` must stay OUT of the Cloud files' queue. A queued cloud write that falls back to the vault (state D)
// reaches it as `sealBytes -> ensureVaultOpen -> finishPendingRekey -> finishRekey`; queued too, it would wait on the
// very run that is waiting for it, forever.
import { afterAll, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withCloudFiles } from './cloud-machine-migrate'
import { finishRekey } from './rekey'
import { __resetVaultForTests } from './service'

afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'rekey-queue-done-')), 'vault') }) })

test('finishRekey called from INSIDE withCloudFiles (the state-D fallback path) settles — it never queues behind its caller', async () => {
  __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'rekey-queue-')), 'vault') })
  let timer: ReturnType<typeof setTimeout> | undefined
  const inner = withCloudFiles(() => finishRekey([]))
  const deadlock = new Promise<string>(res => { timer = setTimeout(() => res('deadlock'), 2000) })
  const outcome = await Promise.race([inner.then(() => 'settled'), deadlock])
  clearTimeout(timer)
  expect(outcome).toBe('settled')
})
