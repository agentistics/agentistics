/**
 * test-tmpdir.testing.ts — THE `bun test` preload (bunfig.toml): one private TMPDIR per run, removed
 * when the run ends. It then loads `test-preload.ts`.
 *
 * Hundreds of test files create folders under `os.tmpdir()` and not all of them remove them; on a
 * tmpfs `/tmp` that is RAM filling up run after run. Pointing TMPDIR at a folder of the run's own
 * makes "remove what the run created" one `rm`, for today's tests and the next ones.
 * `test-run-tmp.testing.ts` decides where that folder goes and removes it.
 *
 * `os.tmpdir()` re-reads the variable, so code in this process follows. A child gets it only when
 * spawned with `env: process.env` (or a copy): Bun hands a child with no `env` the variables it
 * started with. A path written as `/tmp/...` is outside it too — such a test removes its own. A
 * SIGKILLed run leaves its one folder behind.
 */
import { afterAll } from 'bun:test'
import { tmpdir } from 'node:os'
import { openRunTmp } from './test-run-tmp.testing'

const run = openRunTmp(tmpdir())
process.env.TMPDIR = run.dir
// The sweep's scope: the temporary directory that contains the run's folder.
process.env.AGENTISTICS_TEST_TMP_PARENT = run.parent

// A dynamic import, so it runs with TMPDIR already set and registers its sweep BEFORE the removal below.
await import('./test-preload')

// `afterAll` hooks run in the order they were registered: the sweep, then this.
afterAll(run.remove)
// SIGINT/SIGTERM: the sweep's handler ends with `process.exit`, which is what fires this.
process.on('exit', run.remove)
