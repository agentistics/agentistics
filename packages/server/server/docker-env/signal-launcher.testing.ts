/**
 * TEST FIXTURE — the docker launcher as its OWN process, so a test can signal it without signalling the test
 * runner. `argv[2]` is the JSON of the run input; the outcome is printed as the last line.
 */
import { GIB, runInDocker } from './docker-run'

const input = JSON.parse(process.argv[2]!)
const out = await runInDocker({ ...input, memAvailable: () => 10 * GIB, memTotal: () => 12 * GIB, log: () => {} })
process.stdout.write(`\nOUTCOME ${JSON.stringify(out)}\n`)
process.exit(0)
