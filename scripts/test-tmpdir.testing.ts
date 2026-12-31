/**
 * test-tmpdir.testing.ts — THE `bun test` preload (bunfig.toml): one private TMPDIR per run, removed
 * when the run ends. It then loads `test-preload.ts`.
 *
 * Hundreds of test files create folders under `os.tmpdir()` and not all of them remove them; on a
 * tmpfs `/tmp` that is RAM filling up run after run. Pointing TMPDIR at a folder of the run's own
 * makes "remove what the run created" one `rm`, for today's tests and the next ones.
 *
 * `os.tmpdir()` re-reads the variable, so code in this process follows. A child gets it only when
 * spawned with `env: process.env` (or a copy): Bun hands a child with no `env` the variables it
 * started with. A path written as `/tmp/...` is outside it too — such a test removes its own. A
 * SIGKILLed run leaves its one folder behind.
 */
import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Kept short: unix sockets live under here and their paths are capped near 100 bytes.
const parent = tmpdir()
const dir = mkdtempSync(join(parent, 'agt-'))
process.env.TMPDIR = dir
// The sweep's scope stays the temporary directory the run was started with, which contains `dir`.
process.env.AGENTISTICS_TEST_TMP_PARENT = parent

function remove(): void {
  // A test may have left a folder without write permission; never fail the run over it.
  try { rmSync(dir, { recursive: true, force: true }) } catch (e) { console.error(`[test-tmpdir] could not remove ${dir}: ${e}`) }
}

// A dynamic import, so it runs with TMPDIR already set and registers its sweep BEFORE the removal below.
await import('./test-preload')

// `afterAll` hooks run in the order they were registered: the sweep, then this.
afterAll(remove)
// SIGINT/SIGTERM: the sweep's handler ends with `process.exit`, which is what fires this.
process.on('exit', remove)
