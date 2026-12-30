/**
 * Run by `pack-wiring.test.ts` in its own process on a throwaway directory: every way `/api/data` builds its answer.
 * First run: the quick payload, then the full build. Second run (`snapshot`): the previous run's snapshot.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CANARY, PACK_BODY } from './pack-redact.testing'

const data = await import('./data')
const quoted = `${CANARY}\n${PACK_BODY}`

if (process.argv[2] === 'snapshot') {
  // An older build's snapshot holds the text as it was: put it back before reading.
  const { snapshotPath } = await import('./data-snapshot')
  const { AGENTISTICS_DATA_DIR } = await import('./config')
  const file = snapshotPath(AGENTISTICS_DATA_DIR)
  const text = await Bun.file(file).text()
  await Bun.write(file, text.replaceAll('[agentistics pack test-pack · its content is not shown]', JSON.stringify(quoted).slice(1, -1)))
  console.log(JSON.stringify({ snapshot: await data.loadDataSnapshot() }))
  process.exit(0)
}

const { CONSOLIDATED_DIR, WORKFLOWS_STORE_DIR, AGENTISTICS_DATA_DIR } = await import('./config')
const { snapshotPath } = await import('./data-snapshot')
await mkdir(join(CONSOLIDATED_DIR, 'claude'), { recursive: true })
await writeFile(join(CONSOLIDATED_DIR, 'claude', 'stored-1.json'), JSON.stringify({
  session_id: 'stored-1', harness: 'claude', project_path: '/work/proj', start_time: '2026-01-01T10:00:00.000Z', first_prompt: quoted,
  agentMetrics: { invocations: [{ toolUseId: 't', agentType: 'x', description: quoted }] },
}))
await mkdir(WORKFLOWS_STORE_DIR, { recursive: true })
await writeFile(join(WORKFLOWS_STORE_DIR, 'wf_1.json'), JSON.stringify({
  runId: 'wf_1', name: 'run', sessionId: 'stored-1', status: 'completed', startedAt: '2026-01-01T10:00:00.000Z', durationMs: 1,
  phases: [], agents: [{ label: quoted, phase: '' }], totals: {},
}))

data.setBuildDelayForTest(1500)
const quick = await data.buildApiResponseForClient()
const full = await data.buildApiResponse()
for (let i = 0; i < 100 && !(await Bun.file(snapshotPath(AGENTISTICS_DATA_DIR)).exists()); i++) await Bun.sleep(50)
console.log(JSON.stringify({ quick, full }))
process.exit(0)
