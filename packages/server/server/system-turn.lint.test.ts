/**
 * CHAT.AVISO-NOQ — every turn the server types into a session by ITSELF must open with a header the chat
 * recognises (`parseInjectedHeader`), or it renders as the owner's own prompt bubble (owner, 01/12: the
 * no-questions notice). Three gates:
 *  1. no server literal opens with the old `[agentistics · …` form;
 *  2. every `[from …]` header literal in the server parses;
 *  3. the files that can type into a session are a closed list with a count per file, so a NEW send path
 *     fails here until somebody decided what header it wears (system) or that it is the person's text.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseInjectedHeader, systemTurn } from '@agentistics/core'

const ROOT = join(import.meta.dir)

function sources(dir = ROOT): Array<{ file: string; code: string }> {
  const out: Array<{ file: string; code: string }> = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'fixtures' && e.name !== 'node_modules') out.push(...sources(p)); continue }
    if (!e.name.endsWith('.ts') || /\.(test|generated)\.ts$|\.d\.ts$/.test(e.name)) continue
    // Comments say the headers in words; only code counts.
    const code = readFileSync(p, 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    out.push({ file: relative(ROOT, p), code })
  }
  return out
}
const FILES = sources()

/**
 * Every place that can put a turn into a session. system = the text carries a recognised header;
 * person = it is the person's own words (composer, broadcast, a thread send, a refused prompt replayed).
 */
const SINKS: Record<string, { count: number; why: string }> = {
  'away.ts': { count: 2, why: 'system: [from agentistics · away]' },
  'agent-schedule-host.ts': { count: 1, why: 'system: [from agentistics · conta]' },
  'checkin.ts': { count: 2, why: 'system: promptFor opens [from agentistics · check-in]' },
  'cli-start.ts': { count: 6, why: 'person: reopen prompt, broadcast; system: hand-off flush [from agentistics · relay]; internal redirect' },
  'delivery/host.ts': { count: 1, why: 'system: [from flow …] added or already in the text' },
  'flows/host-ops.ts': { count: 1, why: 'system: the nudge opens [from flow … · nudge]' },
  'flows/owner-message.ts': { count: 1, why: 'person: records a relayed owner message, types nothing' },
  'index.ts': { count: 2, why: 'person: composer-task route; system: hand-off relay forwardText' },
  'remote-runner/main.ts': { count: 1, why: 'person: the lost request of the person, sent again as they wrote it' },
  'sessions/auto-switch-io.ts': { count: 1, why: 'system resume line has a header; the replayed refused prompt is the person\'s' },
  'sessions/fleet-row.ts': { count: 1, why: 'the verb list; types nothing' },
  'sessions/fleet-web.ts': { count: 2, why: 'system: hand-off hint [from agentistics · question]; person: the composer case' },
  'sessions/noq-runner.ts': { count: 2, why: 'system: systemTurn(no-questions)' },
  'sessions/prompt-outbox.ts': { count: 1, why: 'person: retains the composer request shape; types nothing itself' },
  'sessions/retire-runner.ts': { count: 2, why: 'system: orphan notice [from agentistics · custody …]; overdue notice [from agentistics · overdue …]' },
  'sessions/session-message.ts': { count: 1, why: 'system: [from session …] header' },
  'sessions/session-roles.ts': { count: 1, why: 'system: roleChangeNote [from agentistics · role]' },
  'sessions/task-threads.ts': { count: 1, why: 'person: the explicit thread send' },
}
const SINK = /action: *'prompt'|\bpromptSession!?\??\.?\(/g

describe('system turns carry a recognised header', () => {
  test('no server literal opens with the headerless "[agentistics · …" form', () => {
    // away.ts rewrites a core briefing line that `[from agentistics · away]` then wraps. `[agentistics](url)` is a link.
    const bad = FILES.filter(f => f.file !== 'away.ts' && /[`'"]\[agentistics(?: ·|\](?!\())/.test(f.code)).map(f => f.file)
    expect(bad).toEqual([])
  })

  test('every [from …] header literal in the server parses', () => {
    const bad: string[] = []
    let seen = 0
    for (const f of FILES) {
      for (const m of f.code.matchAll(/[`'"](\[from (?:agentistics|flow|session)[ ][^\]\n]*\])/g)) {
        seen++
        const header = m[1]!.replace(/\$\{[^}]*\}/g, 'x')
        if (!parseInjectedHeader(`${header}\nbody`)) bad.push(`${f.file}: ${m[1]}`)
      }
    }
    expect(seen).toBeGreaterThan(10)
    expect(bad).toEqual([])
  })

  test('the send paths are the audited list (a new one must be added here, with its header decided)', () => {
    const found: Record<string, number> = {}
    for (const f of FILES) {
      const n = f.code.match(SINK)?.length ?? 0
      if (n) found[f.file] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(SINKS).map(([k, v]) => [k, v.count])))
  })

  test('systemTurn writes what the parser reads', () => {
    expect(parseInjectedHeader(systemTurn('no-questions', 'a\nb'))).toEqual({ origin: 'agentistics', kind: 'no-questions', body: 'a\nb' })
  })
})
