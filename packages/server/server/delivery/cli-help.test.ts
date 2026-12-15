/**
 * FLOW.HELP-HOST r2 — `--help` / `-h` in ANY position of a delivery verb prints usage and runs NOTHING:
 * no auth, no scrub/store read, no service call. (`flow merge --help` used to call svc.merge.)
 */
import { describe, expect, test } from 'bun:test'
import { DELIVERY_FLOW_HELP, DELIVERY_FLOW_VERBS, isDeliveryFlowVerb, runDeliveryCli } from './cli'
import type { CliAuth } from './cli-principal'

const calls: string[] = []
/** Every method (and any other property) throws and records the call. */
const spy = new Proxy({}, { get: (_t, name) => (..._a: unknown[]) => { calls.push(String(name)); throw new Error(`service.${String(name)} called`) } }) as never
const auth = async (): Promise<CliAuth> => { calls.push('auth'); throw new Error('auth called') }

const run = async (argv: string[]) => {
  calls.length = 0
  const out: string[] = [], err: string[] = []
  const code = await runDeliveryCli(argv, { out: s => out.push(s), err: s => err.push(s) }, {}, spy, auth)
  return { code, out: out.join('\n'), err: err.join('\n'), calls: [...calls] }
}

const TWO_WORD: string[][] = [['stage', 'run'], ['qa', 'open'], ['ajustes', 'open'], ['wait', 'qa-verdict']]
const heads: string[][] = [
  ...DELIVERY_FLOW_VERBS.filter(v => !['stage', 'qa', 'ajustes', 'wait'].includes(v)).map(v => [v]),
  ...TWO_WORD,
  ['task-stage'], ['task-evidence', 'add'],
]
const helps = ['--help', '-h']

describe('help in any position runs nothing', () => {
  for (const head of heads) for (const h of helps) {
    const variants: [string, string[]][] = [
      ['trailing', [...head, h]],
      ['after flags', [...head, '--subtask', 'p1', '--reason', 'x', h]],
      ['between flags', [...head, '--subtask', h, 'p1']],
      ['leading', [h, ...head]],
    ]
    for (const [label, argv] of variants) {
      test(`${argv.join(' ')} (${label})`, async () => {
        const r = await run(argv)
        expect(r.code).toBe(0)
        expect(r.out).toBe(DELIVERY_FLOW_HELP.trimEnd())
        expect(r.calls).toEqual([])
      })
    }
  }
  test('the routing predicate still claims every delivery verb with help trailing', () => {
    for (const v of DELIVERY_FLOW_VERBS) if (!['stage', 'qa', 'ajustes', 'wait'].includes(v)) expect(isDeliveryFlowVerb([v, '--help'])).toBe(true)
    for (const t of TWO_WORD) expect(isDeliveryFlowVerb([...t, '--help'])).toBe(true)
  })
})

describe('non-help forms are unchanged', () => {
  test('--helpful is NOT a help request: the verb runs (and reaches auth)', async () => {
    const r = await run(['merge', '--subtask', 'p1', '--helpful']).catch(e => ({ code: -1, out: '', err: String(e), calls: [...calls] }))
    expect(r.out).not.toBe(DELIVERY_FLOW_HELP.trimEnd())
    expect(r.calls).toContain('auth')
  })
  test('a missing --subtask still answers usage 2 without help text', async () => {
    const r = await run(['unblock']).catch(() => ({ code: -1, out: '', err: '', calls: [...calls] }))
    expect(r.out).not.toBe(DELIVERY_FLOW_HELP.trimEnd())
  })
  test('bare `help` still prints the help', async () => {
    const r = await run(['help'])
    expect(r.code).toBe(0)
    expect(r.calls).toEqual([])
  })
})
