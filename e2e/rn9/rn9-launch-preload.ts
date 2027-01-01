/**
 * TEST ONLY (e2e/rn9/rn9-bring.sh): preloaded into the server of ONE throwaway run. No source, build or preference
 * carries any of it.
 *
 * 1. The Cloud launch switch is on, in memory.
 * 2. Stand-in for the person's click: the app refuses a Cloud write from a process descended from an assistant session,
 *    and without its own network/pid namespace (no slirp4netns) a run started by a session still descends from one.
 *    Once the check has SEEN that refusal it creates E2E_PERSON_GESTURE, and from then on this throwaway server takes
 *    its callers for the person. Until then the real identification answers.
 */
import { readFileSync } from 'node:fs'
import { setCloudLaunchedForTests } from '../../packages/server/server/cloud/launch'

setCloudLaunchedForTests(true)

Bun.plugin({
  name: 'rn9-e2e-person',
  setup(build) {
    build.onLoad({ filter: /[\\/]browser[\\/]browser-caller-proc\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, 'utf8')
      const own = source.replace('export function identifyCaller(', 'function identifyReally(')
      if (own === source) throw new Error('rn9-e2e: identifyCaller moved; update the preload')
      return {
        loader: 'ts',
        contents: `${own}
import { existsSync as gestureMade } from 'node:fs'
export function identifyCaller(input: Parameters<typeof identifyReally>[0]): CallerVerdict {
  const file = process.env.E2E_PERSON_GESTURE
  return file && gestureMade(file) ? { kind: 'person', via: 'process', pid: 0 } : identifyReally(input)
}
`,
      }
    })
  },
})
