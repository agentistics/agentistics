/**
 * fleet-spawn.test.ts — the checks the cockpit's wizard performs by construction, performed
 * explicitly on a request that arrived over HTTP.
 */
import { describe, expect, it } from 'bun:test'
import { planFleetSpawn, type SpawnHarness } from './fleet-spawn'

const HARNESSES: SpawnHarness[] = [
  { id: 'claude', supportsModel: true, efforts: [] },
  { id: 'codex', supportsModel: true, efforts: [] },
  { id: 'agy', supportsModel: true, efforts: ['low', 'medium', 'high'] },
  { id: 'kimi', supportsModel: false, efforts: [] },
]

describe('planFleetSpawn', () => {
  it('REST/MCP: a named account of an assistant that is not installed is refused as such', () => {
    // `gemini` is not offered (no CLI), and the request names one of its accounts.
    const out = planFleetSpawn({ harness: 'gemini', cwd: '/srv/work', account: 'acc_1' }, HARNESSES,
      { enabled: true, accounts: [], notInstalled: ['gemini'] })
    expect(out).toMatchObject({ ok: false, reason: 'harness_not_installed' })
  })

  it('accepts the ordinary request and never asks to attach', () => {
    const out = planFleetSpawn({ harness: 'claude', cwd: '/home/me/repo' }, HARNESSES)
    expect(out).toEqual({
      ok: true,
      plan: { harness: 'claude', cwd: '/home/me/repo', accountDecided: true, attach: false },
    })
  })

  it('carries every optional field through, trimmed', () => {
    const out = planFleetSpawn({
      harness: 'agy',
      cwd: '/srv/work',
      task: '  ship it  ',
      prompt: ' read the docs ',
      model: ' gemini-3.6-flash ',
      effort: 'high',
      label: ' docs pass ',
    }, HARNESSES)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan).toEqual({
      harness: 'agy',
      cwd: '/srv/work',
      task: 'ship it',
      prompt: 'read the docs',
      model: 'gemini-3.6-flash',
      effort: 'high',
      label: 'docs pass',
      accountDecided: true,
      attach: false,
    })
  })

  it('derives the leader role from either localized leader title prefix', () => {
    for (const label of ['[ LEADER ] - English', '[ LÍDER ] - Português']) {
      const out = planFleetSpawn({ harness: 'claude', cwd: '/srv/work', label }, HARNESSES)
      expect(out.ok && out.plan.role).toBe('leader')
    }
    const worker = planFleetSpawn({ harness: 'claude', cwd: '/srv/work', label: 'ordinary' }, HARNESSES)
    expect(worker.ok && 'role' in worker.plan).toBe(false)
  })

  it('treats a blank optional field as absent, never as an empty value', () => {
    // A label of '' would name a row with nothing, and the row would then have no name at all
    // rather than the derived one.
    const out = planFleetSpawn({ harness: 'claude', cwd: '/x', label: '   ', task: '' }, HARNESSES)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan).not.toHaveProperty('label')
    expect(out.plan).not.toHaveProperty('task')
  })

  it('refuses a harness this machine cannot start, and names it', () => {
    const out = planFleetSpawn({ harness: 'gemini', cwd: '/x' }, HARNESSES)
    expect(out).toEqual({ ok: false, reason: 'unknown_harness', detail: 'gemini' })
  })

  it('refuses a missing harness without inventing a detail', () => {
    expect(planFleetSpawn({ cwd: '/x' }, HARNESSES)).toEqual({ ok: false, reason: 'unknown_harness' })
  })

  it('refuses a relative directory rather than resolving it', () => {
    // It would resolve against the SERVER's working directory — wherever `agentop server` was
    // started — and the session would open somewhere nobody named.
    expect(planFleetSpawn({ harness: 'claude', cwd: 'repo' }, HARNESSES))
      .toEqual({ ok: false, reason: 'cwd_relative', detail: 'repo' })
    expect(planFleetSpawn({ harness: 'claude', cwd: './repo' }, HARNESSES))
      .toEqual({ ok: false, reason: 'cwd_relative', detail: './repo' })
    expect(planFleetSpawn({ harness: 'claude', cwd: '~/repo' }, HARNESSES))
      .toEqual({ ok: false, reason: 'cwd_relative', detail: '~/repo' })
  })

  it('refuses a Windows path — there is no Windows session backend to honour it', () => {
    expect(planFleetSpawn({ harness: 'claude', cwd: 'C:\\src\\repo' }, HARNESSES).ok).toBe(false)
  })

  it('refuses a path carrying a NUL byte', () => {
    // It truncates the path in every syscall that eventually receives it.
    expect(planFleetSpawn({ harness: 'claude', cwd: '/home/me\0/etc' }, HARNESSES).ok).toBe(false)
  })

  it('refuses a missing directory outright', () => {
    expect(planFleetSpawn({ harness: 'claude' }, HARNESSES)).toEqual({ ok: false, reason: 'cwd_missing' })
    expect(planFleetSpawn({ harness: 'claude', cwd: '   ' }, HARNESSES)).toEqual({ ok: false, reason: 'cwd_missing' })
  })

  it('validates effort against the CLI\'s own closed enum', () => {
    expect(planFleetSpawn({ harness: 'agy', cwd: '/x', effort: 'ultra' }, HARNESSES))
      .toEqual({ ok: false, reason: 'unknown_effort', detail: 'ultra' })
    // A harness with no effort flag has an EMPTY enum, so any effort is refused rather than sent.
    expect(planFleetSpawn({ harness: 'claude', cwd: '/x', effort: 'high' }, HARNESSES).ok).toBe(false)
  })

  it('never validates a model, only whether the harness has the flag', () => {
    // `claude --help` documents --model as an alias "or a model's full name": a fixed list would
    // reject valid input the day a model ships.
    const out = planFleetSpawn({ harness: 'claude', cwd: '/x', model: 'some-model-shipped-today' }, HARNESSES)
    expect(out.ok).toBe(true)
    expect(planFleetSpawn({ harness: 'kimi', cwd: '/x', model: 'anything' }, HARNESSES))
      .toEqual({ ok: false, reason: 'model_unsupported', detail: 'kimi' })
    // …and a harness with no model flag is perfectly startable without one.
    expect(planFleetSpawn({ harness: 'kimi', cwd: '/x' }, HARNESSES).ok).toBe(true)
  })

  it('is total — a body of junk is refused, never thrown on', () => {
    expect(planFleetSpawn({ harness: 42, cwd: [] } as never, HARNESSES).ok).toBe(false)
    expect(planFleetSpawn({} as never, HARNESSES).ok).toBe(false)
    expect(planFleetSpawn({ harness: 'claude', cwd: '/x', effort: 7 } as never, HARNESSES).ok).toBe(true)
  })

  it('refuses everything when this machine can start nothing', () => {
    expect(planFleetSpawn({ harness: 'claude', cwd: '/x' }, []).ok).toBe(false)
  })

  describe('force — a STRICT typeof check, never a truthiness one', () => {
    it('carries force through only for the literal boolean true', () => {
      const out = planFleetSpawn({ harness: 'claude', cwd: '/x', force: true }, HARNESSES)
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(out.plan.force).toBe(true)
    })

    it('omits force from the plan when absent — never a stored `false`', () => {
      const out = planFleetSpawn({ harness: 'claude', cwd: '/x' }, HARNESSES)
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(out.plan).not.toHaveProperty('force')
    })

    it('a truthy STRING is never consent — "false", "0" and "" all read as no override', () => {
      for (const bad of ['false', '0', '', 'true']) {
        const out = planFleetSpawn({ harness: 'claude', cwd: '/x', force: bad }, HARNESSES)
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(out.plan).not.toHaveProperty('force')
      }
    })

    it('a bare truthy value (1, an object) is never consent either', () => {
      for (const bad of [1, {}, [] as unknown, 'true'] as unknown[]) {
        const out = planFleetSpawn({ harness: 'claude', cwd: '/x', force: bad }, HARNESSES)
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(out.plan).not.toHaveProperty('force')
      }
    })

    it('an explicit false is indistinguishable from absent', () => {
      const out = planFleetSpawn({ harness: 'claude', cwd: '/x', force: false }, HARNESSES)
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(out.plan).not.toHaveProperty('force')
    })
  })
})

describe('planFleetSpawn — parent', () => {
  it('carries an explicit parent session id, trimmed; blank is absent', () => {
    const ok = planFleetSpawn({ harness: 'claude', cwd: '/r', parent: '  abc123  ' }, HARNESSES)
    expect(ok.ok && ok.plan.parentSessionId).toBe('abc123')
    const none = planFleetSpawn({ harness: 'claude', cwd: '/r', parent: '  ' }, HARNESSES)
    expect(none.ok && 'parentSessionId' in none.plan).toBe(false)
  })
})

describe('planFleetSpawn — parentVerified', () => {
  it('is carried only with a parent and a strict true', () => {
    const yes = planFleetSpawn({ harness: 'claude', cwd: '/r', parent: 'p', parentVerified: true }, HARNESSES)
    expect(yes.ok && yes.plan.parentVerified).toBe(true)
    const str = planFleetSpawn({ harness: 'claude', cwd: '/r', parent: 'p', parentVerified: 'true' }, HARNESSES)
    expect(str.ok && 'parentVerified' in str.plan).toBe(false)
    const orphan = planFleetSpawn({ harness: 'claude', cwd: '/r', parentVerified: true }, HARNESSES)
    expect(orphan.ok && 'parentVerified' in orphan.plan).toBe(false)
  })
})

it('handoff is read only with a parent and a strict true', () => {
  const h = [{ id: 'claude', supportsModel: true, efforts: [] }]
  const base = { harness: 'claude', cwd: '/tmp/x' }
  const ok = (b: object) => { const d = planFleetSpawn({ ...base, ...b }, h); return d.ok ? d.plan : null }
  expect(ok({ parent: 'p1', handoff: true })?.handoff).toBe(true)
  expect(ok({ handoff: true })?.handoff).toBeUndefined()
  expect(ok({ parent: 'p1', handoff: 'true' })?.handoff).toBeUndefined()
})

describe('planFleetSpawn — MODE.EVERYWHERE', () => {
  const H: SpawnHarness[] = [
    { id: 'claude', supportsModel: true, efforts: [], modes: ['default', 'accept-edits', 'plan', 'no-questions'] },
    { id: 'codex', supportsModel: true, efforts: [], modes: ['default', 'accept-edits', 'no-questions'] },
    { id: 'kimi', supportsModel: false, efforts: [] },
  ]
  it('a mode the harness can start in rides the plan', () => {
    const out = planFleetSpawn({ harness: 'claude', cwd: '/r', mode: 'no-questions' }, H)
    expect(out.ok && out.plan.mode).toBe('no-questions')
  })
  it('an EXPLICIT "default" rides the plan so autonomous mode cannot override it', () => {
    const out = planFleetSpawn({ harness: 'kimi', cwd: '/r', mode: 'default' }, H)
    expect(out.ok && out.plan.mode).toBe('default')
  })
  it('no mode stated stays absent (autonomous mode may fill it)', () => {
    const out = planFleetSpawn({ harness: 'kimi', cwd: '/r' }, H)
    expect(out.ok && out.plan.mode).toBeUndefined()
  })
  it('a mode this harness cannot start in here is REFUSED, never started in another', () => {
    expect(planFleetSpawn({ harness: 'codex', cwd: '/r', mode: 'plan' }, H)).toEqual({ ok: false, reason: 'unknown_mode', detail: 'plan' })
    expect(planFleetSpawn({ harness: 'kimi', cwd: '/r', mode: 'plan' }, H)).toEqual({ ok: false, reason: 'unknown_mode', detail: 'plan' })
    expect(planFleetSpawn({ harness: 'claude', cwd: '/r', mode: 'yolo' }, H)).toEqual({ ok: false, reason: 'unknown_mode', detail: 'yolo' })
    expect(planFleetSpawn({ harness: 'claude', cwd: '/r', mode: 7 }, H).ok).toBe(true) // not text: not a mode at all
  })
})

describe('planFleetSpawn — per-session away', () => {
  it('true/false/inherit ride the plan; absent stays absent (inherit)', () => {
    for (const v of [true, false, 'inherit'] as const) {
      const out = planFleetSpawn({ harness: 'claude', cwd: '/r', away: v }, HARNESSES)
      expect(out.ok && out.plan.away).toBe(v)
    }
    const none = planFleetSpawn({ harness: 'claude', cwd: '/r' }, HARNESSES)
    expect(none.ok && 'away' in none.plan).toBe(false)
  })
  it('a truthy string is refused, never read as consent', () => {
    expect(planFleetSpawn({ harness: 'claude', cwd: '/r', away: 'true' }, HARNESSES)).toEqual({ ok: false, reason: 'bad_away', detail: 'true' })
  })
})

describe('planFleetSpawn — the account (PLAN.ACCOUNTS D3)', () => {
  const accounts = {
    enabled: true,
    accounts: [
      { id: 'acc_home', harness: 'claude' as const, root: null, bound: true, available: true, firstSeen: 1 },
      { id: 'acc_two', harness: 'claude' as const, root: '/data/accounts/claude/r_2', bound: true, available: true, firstSeen: 2 },
      { id: 'acc_off', harness: 'claude' as const, root: '/data/accounts/claude/r_3', bound: true, available: false, firstSeen: 3 },
      { id: 'acc_gone', harness: 'claude' as const, root: '/data/accounts/claude/r_4', bound: true, available: true, retired: true, firstSeen: 4 },
    ],
    picks: { claude: 'acc_two' },
  }
  const base = { harness: 'claude', cwd: '/home/me/repo' }

  it('flag off: the plan is exactly what it was, and an explicit account is refused in words', () => {
    expect(planFleetSpawn(base, HARNESSES)).toEqual({ ok: true, plan: { harness: 'claude', cwd: '/home/me/repo', accountDecided: true, attach: false } })
    expect(planFleetSpawn({ ...base, account: 'acc_two' }, HARNESSES)).toMatchObject({ ok: false, reason: 'accounts_disabled' })
  })
  it('an explicit account is carried by id', () => {
    expect(planFleetSpawn({ ...base, account: 'acc_two' }, HARNESSES, accounts)).toMatchObject({ ok: true, plan: { accountId: 'acc_two' } })
  })
  it('an agent (verified identity) asking for an account off for agents → account_unavailable', () => {
    expect(planFleetSpawn({ ...base, account: 'acc_off', callerVerified: true }, HARNESSES, accounts))
      .toEqual({ ok: false, reason: 'account_unavailable', detail: 'acc_off' })
  })
  it('the owner (no verified identity) may still choose it', () => {
    expect(planFleetSpawn({ ...base, account: 'acc_off' }, HARNESSES, accounts)).toMatchObject({ ok: true, plan: { accountId: 'acc_off' } })
  })
  it('callerVerified is honoured only as the literal true (the route overwrites it anyway)', () => {
    expect(planFleetSpawn({ ...base, account: 'acc_off', callerVerified: 'true' }, HARNESSES, accounts).ok).toBe(true)
  })
  it('unknown id → unknown_account; a retired one → account_retired; a non-string → unknown_account', () => {
    expect(planFleetSpawn({ ...base, account: 'acc_nope' }, HARNESSES, accounts)).toMatchObject({ ok: false, reason: 'unknown_account' })
    expect(planFleetSpawn({ ...base, account: 'acc_gone' }, HARNESSES, accounts)).toMatchObject({ ok: false, reason: 'account_retired' })
    expect(planFleetSpawn({ ...base, account: 7 }, HARNESSES, accounts)).toMatchObject({ ok: false, reason: 'unknown_account' })
  })
  it('no account → the router pick', () => {
    expect(planFleetSpawn(base, HARNESSES, accounts)).toMatchObject({ ok: true, plan: { accountId: 'acc_two' } })
  })
  it('the verified identity travels to the host; the decision is marked made', () => {
    expect(planFleetSpawn({ ...base, callerVerified: true }, HARNESSES, accounts))
      .toMatchObject({ ok: true, plan: { accountId: 'acc_two', accountDecided: true, callerVerified: true } })
    const plan = planFleetSpawn(base, HARNESSES, accounts)
    expect(plan.ok && 'callerVerified' in plan.plan).toBe(false)
  })
  it('flag off: an agent is still refused the default root whose login is off for agents', () => {
    const off = { enabled: false, accounts: [{ id: 'acc_home', harness: 'claude' as const, root: null, bound: true, available: false, firstSeen: 1 }] }
    expect(planFleetSpawn({ ...base, callerVerified: true }, HARNESSES, off))
      .toEqual({ ok: false, reason: 'account_unavailable', detail: 'acc_home' })
    expect(planFleetSpawn(base, HARNESSES, off)).toMatchObject({ ok: true })
  })
  it('a usage error is reported before an account refusal', () => {
    expect(planFleetSpawn({ ...base, cwd: 'rel', account: 'acc_off', callerVerified: true }, HARNESSES, accounts))
      .toMatchObject({ ok: false, reason: 'cwd_relative' })
  })
})
