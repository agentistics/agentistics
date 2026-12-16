import { modelsFor } from '@agentistics/core'
import { describe, expect, it, test } from 'bun:test'
import { HARNESS_ORDER, SPAWN_SPECS_MODEL_IDS, type CanonicalMode, type HarnessId } from '@agentistics/core'
import { harnessSpawnability } from './harness-spawnable'
import { SPAWN_SPECS, conversationLinkGoneForever, conversationLinkable, planSpawn, tuiStartModes } from './spawn-spec'

describe('SPAWN_SPECS', () => {
  it('has an entry for every harness', () => {
    for (const id of HARNESS_ORDER) {
      expect(SPAWN_SPECS).toHaveProperty(id)
    }
  })

  it('gives every spawnable harness a way to receive an initial prompt', () => {
    for (const id of HARNESS_ORDER) {
      const spec = SPAWN_SPECS[id]
      if (!spec) continue
      expect(spec.prompt.kind).toBeDefined()
      expect(spec.bin.length).toBeGreaterThan(0)
    }
  })

  it('refuses Hermes as a terminal launcher even when its binary is installed', () => {
    expect(harnessSpawnability('hermes', 0, bin => (bin === 'hermes' ? '/test/bin/hermes' : null))).toEqual({
      spawnable: false,
      unavailableReason: 'Hermes runs only as a structured chat (ACP)',
    })
  })

  it('only ever suggests a model name the harness itself printed', () => {
    // Not a taste rule: a suggestion is offered as a thing that WILL work, and the picker is a
    // closed dropdown, so an id the CLI refuses fails at spawn with nothing on screen to explain
    // it. Every list below was read back from that tool on 2026-09-02 (versions and the exact
    // commands are recorded per harness in spawn-spec.ts); the EMPTY ones are the harnesses whose
    // CLI publishes no list at all, and empty is what makes the picker absent instead of wrong.
    expect(SPAWN_SPECS.claude?.modelSuggestions).toEqual(modelsFor('claude').map(m => m.id))
    expect(SPAWN_SPECS.codex?.modelSuggestions).toEqual(modelsFor('codex').map(m => m.id))
    expect(SPAWN_SPECS.copilot?.modelSuggestions).toEqual(['auto'])
    expect(SPAWN_SPECS.antigravity?.modelSuggestions).toContain('gemini-3.6-flash-high')
    for (const id of ['gemini', 'kimi'] as const) {
      expect(SPAWN_SPECS[id]?.modelSuggestions).toEqual([])
    }
  })

  it('never suggests a model id the CLI was measured to REFUSE', () => {
    // Each of these was shipped here at some point and each was rejected when actually run:
    // `mythos` is in claude's own tier-name regex and not in its catalog; the copilot pair (and
    // `gpt-5.4`, copilot's own help example) come back "not available"; `gemini-2.5-pro` is "no
    // longer available to new users"; and agy's bare `gemini-3.6-flash` is a REPORTED id, not a
    // `--model` value. Pinned so none of them can drift back in from memory.
    const refused = [
      'mythos',
      'claude-sonnet-4.6', 'gpt-5.3-codex', 'gpt-5.4',
      'gemini-2.5-pro',
      'gemini-3.6-flash',
    ]
    for (const id of HARNESS_ORDER) {
      for (const model of SPAWN_SPECS[id]?.modelSuggestions ?? []) {
        expect(refused).not.toContain(model)
      }
    }
  })

  it('suggests names verbatim — no labels, no duplicates, no padding', () => {
    // The same string is typed at `--model` on spawn AND after `/model` mid-conversation, and both
    // match the id exactly. A prettified "Opus 5" is not a failure the user sees: the slash command
    // answers "not found" inside the session and the switch silently does nothing.
    for (const id of HARNESS_ORDER) {
      const models = SPAWN_SPECS[id]?.modelSuggestions ?? []
      expect(new Set(models).size).toBe(models.length)
      for (const model of models) {
        expect(model).toBe(model.trim())
        expect(model.length).toBeGreaterThan(0)
        expect(model).not.toMatch(/\s/)
      }
    }
  })

  it('never offers a model to a harness that has no flag to pass it through', () => {
    for (const id of HARNESS_ORDER) {
      const spec = SPAWN_SPECS[id]
      if (!spec || spec.modelFlag) continue
      expect(spec.modelSuggestions).toEqual([])
    }
  })

  it('never declares an effort flag without the enum that validates it', () => {
    // The two go together or neither is trustworthy: a flag with no accepted list would pass any
    // string through to a CLI that rejects it, which fails after the session has already started.
    for (const id of HARNESS_ORDER) {
      const spec = SPAWN_SPECS[id]
      if (!spec) continue
      expect(Boolean(spec.effortFlag || spec.effortArgs)).toBe(Boolean(spec.efforts?.length))
    }
  })
})

describe('planSpawn', () => {
  test('planSpawn for hermes returns a plan', () => {
    // The structured doors plan before the structured backend takes over; the refusal for a terminal
    // launch lives in `withStructured.spawn`, not here.
    const r = planSpawn({ harness: 'hermes', cwd: '/tmp' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.argv[0]).toBe('hermes')
    const resumed = planSpawn({ harness: 'hermes', cwd: '/tmp', resumeId: 'conv-1' })
    expect(resumed.ok).toBe(true)
  })

  it('puts a claude prompt in the positional slot, after the flags, and marks it for submit', () => {
    // Positional, so the text is in argv — but the backend must still SUBMIT it (an Enter) on a
    // version that pre-fills without auto-submitting, without double-submitting one that does.
    const r = planSpawn({ harness: 'claude', cwd: '/tmp', prompt: 'fix the tests', model: 'opus', effort: 'high' })
    expect(r).toEqual({
      ok: true,
      plan: { argv: ['claude', '--allow-dangerously-skip-permissions', '--model', 'opus', '--effort', 'high', '--', 'fix the tests'], initialPrompt: { mode: 'submit' } },
    })
  })

  it('puts a codex prompt in the positional slot and marks it for submit', () => {
    const r = planSpawn({ harness: 'codex', cwd: '/tmp', prompt: 'implement X', model: 'o3' }, { codexNoDaemon: true })
    expect(r).toEqual({
      ok: true,
      plan: { argv: ['codex', '--no-daemon', '--model', 'o3', '--', 'implement X'], initialPrompt: { mode: 'submit' } },
    })
  })

  it('puts `--` before a positional prompt so a text opening with `-` is never a flag (claude, codex)', () => {
    for (const h of ['claude', 'codex'] as const) {
      const r = planSpawn({ harness: h, cwd: '/tmp', prompt: '--dangerously-skip-permissions' })
      expect(r.ok && r.plan.argv.slice(-2)).toEqual(['--', '--dangerously-skip-permissions'])
    }
    // flag-style harnesses keep their flag (the value follows it); no `--` is added where the CLI was not measured to honour it
    const g = planSpawn({ harness: 'gemini', cwd: '/tmp', prompt: 'x' })
    expect(g.ok && g.plan.argv).not.toContain('--')
  })

  it('a claude prompt that is ONE bare word gets a single leading space (claude dispatches `-- mcp` as a subcommand); every other prompt is untouched', () => {
    const last = (prompt: string, harness: 'claude' | 'codex' = 'claude') => {
      const r = planSpawn({ harness, cwd: '/tmp', prompt }, { codexNoDaemon: false })
      return r.ok ? r.plan.argv.at(-1) : undefined
    }
    for (const w of ['mcp', 'doctor', 'update', 'purge', 'ultrareview', 'setup-token', 'a_b']) expect(last(w)).toBe(` ${w}`)
    for (const p of ['mcp list', 'hello world', '-x', 'ok.', '1abc', 'x\ny', ' mcp', 'é']) expect(last(p)).toBe(p)
    expect(last('mcp', 'codex')).toBe('mcp')
    expect(planSpawn({ harness: 'claude', cwd: '/tmp' })).toMatchObject({ ok: true })
    const none = planSpawn({ harness: 'claude', cwd: '/tmp', prompt: '' })
    expect(none.ok && none.plan.argv).not.toContain('--')
  })

  it('the space still applies to a one-word claude prompt on a resume, and to a capitalised word (`Doctor`)', () => {
    const argv = (over: Record<string, unknown>) => {
      const r = planSpawn({ harness: 'claude', cwd: '/tmp', ...over } as never)
      return r.ok ? r.plan.argv : undefined
    }
    const resumed = argv({ prompt: 'doctor', resumeId: '11111111-2222-3333-4444-555555555555' })
    expect(resumed?.at(-1)).toBe(' doctor')
    expect(resumed?.at(-2)).toBe('--')
    expect(resumed).toContain('--resume')
    for (const w of ['Doctor', 'DOCTOR', 'Mcp']) expect(argv({ prompt: w })?.at(-1)).toBe(` ${w}`)
    expect(argv({ prompt: 'Doctor', resumeId: 'abc' })?.at(-1)).toBe(' Doctor')
  })

  it('omits --no-daemon when Codex does not support it or support is unknown', () => {
    for (const capabilities of [{}, { codexNoDaemon: false }]) {
      expect(planSpawn({ harness: 'codex', cwd: '/tmp', prompt: 'hello' }, capabilities))
        .toEqual({ ok: true, plan: { argv: ['codex', '--', 'hello'], initialPrompt: { mode: 'submit' } } })
      expect(planSpawn({ harness: 'codex', cwd: '/tmp', resumeId: 'thread-1' }, capabilities))
        .toEqual({ ok: true, plan: { argv: ['codex', 'resume', 'thread-1'], conversationId: 'thread-1' } })
    }
  })

  it('kimi 2.1.1 resumes by the session DIRECTORY name: the bare uuid the store keys on gets its `session_` prefix, once', () => {
    const uuid = '7b280b0b-d8ae-4922-b165-07dc06f3c909'
    for (const id of [uuid, `session_${uuid}`]) {
      const r = planSpawn({ harness: 'kimi', cwd: '/tmp', resumeId: id })
      expect(r).toMatchObject({ ok: true, plan: { argv: ['kimi', '-S', `session_${uuid}`] } })
    }
  })

  it('types a kimi prompt in, because kimi has no interactive prompt flag', () => {
    const r = planSpawn({ harness: 'kimi', cwd: '/tmp', prompt: 'implement X' })
    expect(r).toEqual({ ok: true, plan: { argv: ['kimi'], initialPrompt: { mode: 'type', text: 'implement X' } } })
  })

  it('omits the prompt entirely when there is none', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/tmp' })
    expect(r).toEqual({ ok: true, plan: { argv: ['claude', '--allow-dangerously-skip-permissions'] } })
  })

  it('refuses an effort value the harness does not accept, naming the ones it does', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/tmp', effort: 'ultra' })
    expect(r).toEqual({
      ok: false,
      error: { code: 'unknown-effort', harness: 'claude', value: 'ultra', accepted: ['low', 'medium', 'high', 'xhigh', 'max'] },
    })
  })

  it('refuses effort for a harness that has none rather than inventing a flag', () => {
    const r = planSpawn({ harness: 'kimi', cwd: '/tmp', effort: 'high' })
    expect(r).toEqual({ ok: false, error: { code: 'effort-unsupported', harness: 'kimi' } })
  })

  it('passes a gemini prompt through the flag that stays interactive', () => {
    // `--prompt-interactive` rather than the positional `query`: both stay interactive today, but
    // only one says so in its own name, and a positional that silently goes headless is a trap.
    const r = planSpawn({ harness: 'gemini', cwd: '/tmp', prompt: 'find the leak' })
    expect(r).toEqual({ ok: true, plan: { argv: ['gemini', '--prompt-interactive', 'find the leak'] } })
  })

  it('types a copilot prompt in, because its -p exits after answering', () => {
    const r = planSpawn({ harness: 'copilot', cwd: '/tmp', prompt: 'review this' })
    expect(r).toEqual({ ok: true, plan: { argv: ['copilot'], initialPrompt: { mode: 'type', text: 'review this' } } })
  })

  it('accepts agy effort, which its own --help prints as a closed set', () => {
    const r = planSpawn({ harness: 'antigravity', cwd: '/tmp', effort: 'high' })
    expect(r).toEqual({ ok: true, plan: { argv: ['agy', '--effort', 'high'] } })
  })

  it('accepts agy 1.3.2\'s two extra levels, xhigh and max (P-23)', () => {
    for (const effort of ['xhigh', 'max']) {
      expect(planSpawn({ harness: 'antigravity', cwd: '/tmp', effort })).toEqual({ ok: true, plan: { argv: ['agy', '--effort', effort] } })
    }
  })

  it('refuses an agy effort outside that set', () => {
    const r = planSpawn({ harness: 'antigravity', cwd: '/tmp', effort: 'extreme' })
    expect(r).toEqual({
      ok: false,
      error: { code: 'unknown-effort', harness: 'antigravity', value: 'extreme', accepted: ['low', 'medium', 'high', 'xhigh', 'max'] },
    })
  })

  it('refuses effort for gemini, which has no such flag', () => {
    const r = planSpawn({ harness: 'gemini', cwd: '/tmp', effort: 'high' })
    expect(r).toEqual({ ok: false, error: { code: 'effort-unsupported', harness: 'gemini' } })
  })

  it('does NOT validate the model against a closed list', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/tmp', model: 'claude-opus-5-some-future-name' })
    expect(r).toEqual({ ok: true, plan: { argv: ['claude', '--allow-dangerously-skip-permissions', '--model', 'claude-opus-5-some-future-name'] } })
  })
})

describe('assigning the conversation id at spawn', () => {
  it('names the conversation for a harness whose CLI accepts one', () => {
    // claude: `--session-id <uuid>  Use a specific session ID for the conversation`. Verified on
    // 2026-08-14 to produce `~/.claude/projects/<enc>/<uuid>.jsonl` — the same id the adapter reads
    // back, which is what makes recording it worth anything.
    const r = planSpawn({ harness: 'claude', cwd: '/r', conversationId: 'u-1' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.argv).toEqual(['claude', '--allow-dangerously-skip-permissions', '--session-id', 'u-1'])
    expect(r.plan.conversationId).toBe('u-1')
  })

  it('does the same for copilot, whose single flag both sets and resumes', () => {
    const r = planSpawn({ harness: 'copilot', cwd: '/r', conversationId: 'u-2' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.argv).toEqual(['copilot', '--session-id', 'u-2'])
    expect(r.plan.conversationId).toBe('u-2')
  })

  it('records NOTHING for a harness that invents its own id and never reports it', () => {
    // codex, kimi and antigravity. An id recorded here would be one nothing in the store
    // resolves to, which is worse than none: it LOOKS like an exact link. They are linked another
    // way instead — see `conversationLinkable`.
    for (const harness of ['codex', 'kimi', 'antigravity'] as const) {
      const r = planSpawn({ harness, cwd: '/r', conversationId: 'u-3' })
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.plan.argv).not.toContain('u-3')
      expect(r.plan.conversationId).toBeUndefined()
    }
  })

  it('assigns the id to gemini through --session-id, and records it', () => {
    // gemini 0.63.0, VERIFIED LIVE 2026-10-09: `gemini --session-id <uuid>` wrote a chat whose
    // header `sessionId` is that uuid and whose file name ends in its first eight characters. The
    // store keys the chat by `<project>/<file>`, bridged by `SessionMeta.native_session_id`.
    const id = '04d97770-e53f-4b7d-86d2-63bd12ec32eb'
    const r = planSpawn({ harness: 'gemini', cwd: '/r', conversationId: id, prompt: 'hi' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.argv).toEqual(['gemini', '--session-id', id, '--prompt-interactive', 'hi'])
    expect(r.plan.conversationId).toBe(id)
  })

  it('never assigns an id beside a resume — that conversation already has one', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/r', resumeId: 'old', conversationId: 'new' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.argv).toEqual(['claude', '--allow-dangerously-skip-permissions', '--resume', 'old'])
    // The conversation this spawn drives is the one it was told to reopen.
    expect(r.plan.conversationId).toBe('old')
  })

  it('leaves the argv untouched when no id is offered', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/r' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.argv).toEqual(['claude', '--allow-dangerously-skip-permissions'])
    expect(r.plan.conversationId).toBeUndefined()
  })
})

describe('conversationLinkable', () => {
  it('is true exactly where an EXACT link can exist', () => {
    // claude on both counts (`--session-id`, and `~/.claude/sessions/<pid>.json` carrying the tmux
    // session we started it under); copilot on the flag alone.
    expect(conversationLinkable('claude')).toBe(true)
    expect(conversationLinkable('copilot')).toBe(true)
    // antigravity on a third: it has NO assign flag (`--conversation` resumes and refuses an
    // unknown id — measured against agy 1.1.27) and writes no session record, but it holds its own
    // per-process log open, and that log names the conversation it created. See
    // `agy-conversation.ts`; the chain pid -> fd -> log -> conversation is exact at every step.
    expect(conversationLinkable('antigravity')).toBe(true)
    // codex and kimi on the same third route, read by NAME: codex's native binary holds
    // `thread-writer-locks/<id>.lock` and `rollout-…-<id>.jsonl`, kimi opens `session_<id>/…` while
    // writing (measured 2026-10-08, `process-transcript.ts`).
    expect(conversationLinkable('codex')).toBe(true)
    expect(conversationLinkable('kimi')).toBe(true)
  })

  it('is false where every answer would be a harness-and-directory guess', () => {
    // The guess gives every session of one repository the same conversation — the bug that reopened
    // three rows onto one conversation. It is fine to OFFER, and this flag is what stops it being
    // presented as the conversation the row is in. opencode has no spawn spec at all.
    expect(conversationLinkable('opencode')).toBe(false)
  })

  it('is true for gemini, which is handed its id at spawn (F0.2)', () => {
    expect(conversationLinkable('gemini')).toBe(true)
  })
})

describe('conversationLinkGoneForever', () => {
  it('keeps agy recoverable after exit because its managed log outlives the process', () => {
    expect(conversationLinkGoneForever('antigravity')).toBe(false)
  })

  it('is false for a harness with an assign flag or a session-file route', () => {
    // claude and copilot record the link at spawn (or while the harness's own file exists) through a
    // mechanism that has nothing to do with the process's own open fd — an ended, unlinked session of
    // either is a different fact (or, for claude, cannot happen at all) and this function is not the
    // one that answers it.
    expect(conversationLinkGoneForever('claude')).toBe(false)
    expect(conversationLinkGoneForever('copilot')).toBe(false)
  })

  it('is false for a harness that was never linkable in the first place', () => {
    // opencode is `!conversationLinkable` already — `sessConversationBlind` names that, and this
    // function exists for the narrower, DIFFERENT case: a harness that CAN link, in principle, but
    // only within a window that has closed.
    expect(conversationLinkGoneForever('opencode')).toBe(false)
  })

  it('is false for codex and kimi, whose process route is not their ONLY route', () => {
    // An ended, unlinked codex or kimi conversation is still claimed by first sighting once it is in
    // the store — slower, and refused on a shared folder, but not gone.
    expect(conversationLinkGoneForever('codex')).toBe(false)
    expect(conversationLinkGoneForever('kimi')).toBe(false)
  })
})

it('offers exactly the ids harnessModels names, so the picker and the flag agree', () => {
  for (const [harness, spec] of Object.entries(SPAWN_SPECS)) {
    if (!spec) continue
    expect(spec.modelSuggestions ?? [], harness).toEqual(
      SPAWN_SPECS_MODEL_IDS[harness as keyof typeof SPAWN_SPECS_MODEL_IDS] ?? [],
    )
  }
})

/**
 * A DEFAULT MAY NOT EXIST WITHOUT PROVENANCE, and today none of the six CLIs publishes one.
 *
 * The test is here so that filling either field is a deliberate act with a command behind it —
 * exactly the `MODEL_PRICING` / `ContextWindow` rule applied to a third number. Measured
 * 2026-09-04 against claude 2.1.261, codex-cli 0.113.0, gemini 0.55.1, copilot 1.0.82,
 * agy 1.1.25 and kimi 0.38.0; the defaults block in `spawn-spec.ts` records what was run.
 */
it('claims no default model or effort, because no CLI publishes one', () => {
  for (const [harness, spec] of Object.entries(SPAWN_SPECS)) {
    if (!spec) continue
    expect(spec.defaultModel, `${harness} defaultModel`).toBeUndefined()
    expect(spec.defaultEffort, `${harness} defaultEffort`).toBeUndefined()
  }
})

it('never pairs a default with a flag the CLI does not have', () => {
  // A `defaultEffort` on a harness with no `--effort` would be a sentence about a question the
  // wizard never asks — the same shape as reporting "Model: default" where there is no model flag.
  for (const [harness, spec] of Object.entries(SPAWN_SPECS)) {
    if (!spec) continue
    if (spec.defaultModel !== undefined) expect(spec.modelFlag, harness).toBeDefined()
    if (spec.defaultEffort !== undefined) expect(spec.effortFlag, harness).toBeDefined()
  }
})

describe('exclusive managed process log', () => {
  it('agy receives the log override on a fresh spawn and on reopen', () => {
    for (const resumeId of [undefined, 'existing-conversation']) {
      const r = planSpawn({ harness: 'antigravity', cwd: '/r', logFile: '/data/agy-logs/0123456789.log', ...(resumeId ? { resumeId } : {}) })
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.plan.argv).toContain('--log-file')
        expect(r.plan.argv).toContain('/data/agy-logs/0123456789.log')
        expect(r.plan.conversationId).toBe(resumeId)
        if (resumeId) expect(r.plan.argv.slice(1, 3)).toEqual(['--conversation', resumeId])
      }
    }
  })
  it('leaves every other harness argv unchanged', () => {
    for (const harness of ['claude', 'codex', 'gemini', 'copilot', 'kimi', 'opencode'] as const) {
      expect(planSpawn({ harness, cwd: '/r', logFile: '/data/agy-logs/0123456789.log' }))
        .toEqual(planSpawn({ harness, cwd: '/r' }))
    }
  })
})


describe('reopening a gemini conversation by id (F0.2)', () => {
  const id = '04d97770-e53f-4b7d-86d2-63bd12ec32eb'

  it('passes the uuid to --resume, which the CLI accepts beside "latest" and an index', () => {
    // VERIFIED LIVE 2026-10-09, gemini 0.63.0: `--resume <uuid>` reopened the conversation (the
    // model recalled the earlier turn, one chat file) and an unknown uuid was refused by the CLI.
    const r = planSpawn({ harness: 'gemini', cwd: '/r', resumeId: id })
    expect(r).toEqual({ ok: true, plan: { argv: ['gemini', '--resume', id], conversationId: id } })
  })

  it('REFUSES an old synthetic <project>/<file> id instead of launching a CLI that fails unseen', () => {
    const r = planSpawn({ harness: 'gemini', cwd: '/r', resumeId: 'work/session-2026-10-09T10-49-04d97770' })
    expect(r).toEqual({
      ok: false,
      error: { code: 'resume-id-unusable', harness: 'gemini', id: 'work/session-2026-10-09T10-49-04d97770' },
    })
  })

  it('does not refuse an id for a harness that declares no restriction', () => {
    expect(planSpawn({ harness: 'claude', cwd: '/r', resumeId: 'anything' }).ok).toBe(true)
  })
})

describe('MODE.EVERYWHERE — the TUI starts in the asked mode, by its own flag', () => {
  const argvOf = (harness: HarnessId, mode?: CanonicalMode) => {
    const r = planSpawn({ harness, cwd: '/w', ...(mode ? { mode } : {}) })
    if (!r.ok) throw new Error(r.error.code)
    return r.plan
  }
  test('each harness, from its own --help (2026-10-10)', () => {
    expect(argvOf('claude', 'plan').argv).toContain('plan')
    expect(argvOf('claude', 'no-questions').argv).toContain('--dangerously-skip-permissions')
    // MODE.NOQ — every claude start makes bypass REACHABLE from the chip, without turning it on.
    expect(argvOf('claude', 'plan').argv).toContain('--allow-dangerously-skip-permissions')
    expect(planSpawn({ harness: 'claude', cwd: '/r' })).toEqual({ ok: true, plan: { argv: ['claude', '--allow-dangerously-skip-permissions'] } })
    expect(argvOf('codex', 'accept-edits').argv.join(' ')).toContain('--sandbox workspace-write --ask-for-approval on-request')
    expect(argvOf('codex', 'no-questions').argv).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(argvOf('gemini', 'accept-edits').argv.join(' ')).toContain('--approval-mode auto_edit')
    expect(argvOf('gemini', 'no-questions').argv.join(' ')).toContain('--approval-mode yolo')
    expect(argvOf('kimi', 'plan').argv).toContain('--plan')
    expect(argvOf('kimi', 'no-questions').argv).toContain('--auto')
    expect(argvOf('copilot', 'accept-edits').argv).toContain('--allow-tool=write')
    expect(argvOf('copilot', 'no-questions').argv).toEqual(expect.arrayContaining(['--autopilot', '--allow-all']))
    expect(argvOf('antigravity', 'plan').argv.join(' ')).toContain('--mode plan')
    expect(argvOf('antigravity', 'no-questions').argv).toContain('--dangerously-skip-permissions')
  })
  test('"default" and no mode pass nothing — the harness\'s own configuration decides', () => {
    for (const h of HARNESS_ORDER) {
      if (!SPAWN_SPECS[h]) continue
      expect(argvOf(h, 'default').argv).toEqual(argvOf(h).argv)
      expect(argvOf(h).modeNeedsProtocol).toBeUndefined()
    }
  })
  test('a mode the TUI has no flag for is SAID (modeNeedsProtocol), never silently dropped', () => {
    const p = argvOf('codex', 'plan')
    expect(p.modeNeedsProtocol).toBe('plan')
    expect(p.argv.join(' ')).not.toContain('plan')
    expect(tuiStartModes('codex')).toEqual(['default', 'accept-edits', 'no-questions'])
    expect(tuiStartModes('claude')).toEqual(['default', 'accept-edits', 'plan', 'no-questions'])
    expect(tuiStartModes('opencode')).toEqual(['default', 'plan'])
  })
  test('an unknown mode is refused in a sentence', () => {
    const r = planSpawn({ harness: 'claude', cwd: '/w', mode: 'yolo' as CanonicalMode })
    expect(r).toEqual({ ok: false, error: { code: 'unknown-mode', harness: 'claude', value: 'yolo' } })
  })
})

/**
 * `planSpawn` on origin/main BEFORE D3 (v2.137.1), generated by running that file's own function
 * for a fresh spawn and a resume per harness. Pinned literally so a change to every default spawn
 * (a new flag, a new env value) fails here instead of comparing the new function to itself.
 */
const MAIN_PLANS: Partial<Record<HarnessId, { fresh: unknown; resume: unknown }>> = {
  // MODE.NOQ (2026-10-24): claude now starts with --allow-dangerously-skip-permissions — a deliberate change. One-bare-word prompts get a leading space (r2 ALTO-2): the pinned `hi` is now `" hi"`.
  "claude": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "claude",
          "--allow-dangerously-skip-permissions",
          "--session-id",
          "11111111-2222-3333-4444-555555555555",
          "--",
          " hi"
        ],
        "initialPrompt": {
          "mode": "submit"
        },
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "claude",
          "--allow-dangerously-skip-permissions",
          "--resume",
          "11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "codex": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "codex",
          "--",
          "hi"
        ],
        "initialPrompt": {
          "mode": "submit"
        }
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "codex",
          "resume",
          "11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "kimi": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "kimi"
        ],
        "initialPrompt": {
          "mode": "type",
          "text": "hi"
        }
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "kimi",
          "-S",
          "session_11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "gemini": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "gemini",
          "--session-id",
          "11111111-2222-3333-4444-555555555555",
          "--prompt-interactive",
          "hi"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "gemini",
          "--resume",
          "11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "copilot": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "copilot",
          "--session-id",
          "11111111-2222-3333-4444-555555555555"
        ],
        "initialPrompt": {
          "mode": "type",
          "text": "hi"
        },
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "copilot",
          "--session-id",
          "11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "antigravity": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "agy",
          "--prompt-interactive",
          "hi"
        ]
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "agy",
          "--conversation",
          "11111111-2222-3333-4444-555555555555"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "hermes": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "hermes",
          "acp"
        ],
        "initialPrompt": {
          "mode": "type",
          "text": "hi"
        }
      }
    },
    "resume": {
      "ok": true,
      "plan": {
        "argv": [
          "hermes",
          "acp"
        ],
        "conversationId": "11111111-2222-3333-4444-555555555555"
      }
    }
  },
  "opencode": {
    "fresh": {
      "ok": true,
      "plan": {
        "argv": [
          "opencode",
          "--prompt",
          "hi"
        ]
      }
    },
    "resume": {
      "ok": false,
      "error": {
        "code": "resume-id-unusable",
        "harness": "opencode",
        "id": "11111111-2222-3333-4444-555555555555"
      }
    }
  }
}

describe('planSpawn — the account root (PLAN.ACCOUNTS D3)', () => {
  const ISOLATION: Partial<Record<HarnessId, string>> = {
    claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', copilot: 'COPILOT_HOME', gemini: 'GEMINI_CLI_HOME', kimi: 'KIMI_CODE_HOME',
  }
  for (const h of HARNESS_ORDER.filter(h => SPAWN_SPECS[h] !== null)) {
    if (h === 'hermes') continue // Hermes is structured-only; it has no terminal plan to pin.
    const fresh = { harness: h, cwd: '/w', prompt: 'hi', conversationId: '11111111-2222-3333-4444-555555555555' }
    test(`${h}: the default root is byte-identical to origin/main before D3 (pinned argv/env)`, () => {
      const pinned = MAIN_PLANS[h]
      expect(pinned).toBeDefined()
      const resume = { harness: h, cwd: '/w', resumeId: '11111111-2222-3333-4444-555555555555' }
      // Compared as JSON: key-for-key, and an `env: undefined` the pin does not carry is a difference.
      expect(JSON.parse(JSON.stringify(planSpawn(fresh)))).toStrictEqual(pinned!.fresh)
      expect(JSON.parse(JSON.stringify(planSpawn(resume)))).toStrictEqual(pinned!.resume)
    })
    test(`${h}: an account root is its isolation variable, argv untouched`, () => {
      const plain = planSpawn(fresh)
      const out = planSpawn({ ...fresh, account: { root: `/data/accounts/${h}/r_1` } })
      const variable = ISOLATION[h]
      if (!variable) {
        expect(out).toEqual({ ok: false, error: { code: 'account-unsupported', harness: h } })
        return
      }
      expect(out.ok && plain.ok).toBe(true)
      if (!out.ok || !plain.ok) return
      expect(out.plan.argv).toEqual(plain.plan.argv)
      expect(out.plan.env).toEqual({ ...(plain.plan.env ?? {}), [variable]: `/data/accounts/${h}/r_1` })
    })
    test(`${h}: a reopen in an account root carries the variable too`, () => {
      if (!SPAWN_SPECS[h]?.resume || !ISOLATION[h]) return
      const out = planSpawn({ harness: h, cwd: '/w', resumeId: '11111111-2222-3333-4444-555555555555', account: { root: '/r' } })
      expect(out.ok && out.plan.env?.[ISOLATION[h]!]).toBe('/r')
    })
  }
})

describe('opencode has a launcher (V-OPENCODE.2) — argv read from `opencode --help` 1.17.9', () => {
  const ID = 'ses_e7526dd53ffelCCMKnFqHAP4Bu'
  test('a fresh start passes the prompt with --prompt, the model as provider/model, plan as the plan agent', () => {
    expect(planSpawn({ harness: 'opencode', cwd: '/w', prompt: 'x', model: 'anthropic/claude-sonnet', mode: 'plan' })).toEqual({
      ok: true, plan: { argv: ['opencode', '--model', 'anthropic/claude-sonnet', '--agent', 'plan', '--prompt', 'x'] },
    })
  })
  test('a reopen is `--session <ses_…>`; a UUID (another harness\'s id) is refused, never passed', () => {
    expect(planSpawn({ harness: 'opencode', cwd: '/w', resumeId: ID })).toEqual({ ok: true, plan: { argv: ['opencode', '--session', ID], conversationId: ID } })
    expect(planSpawn({ harness: 'opencode', cwd: '/w', resumeId: '11111111-2222-3333-4444-555555555555' })).toMatchObject({ ok: false, error: { code: 'resume-id-unusable' } })
  })
  test('the modes with no flag are said, not dropped; no id can be assigned', () => {
    expect(planSpawn({ harness: 'opencode', cwd: '/w', mode: 'no-questions' })).toMatchObject({ ok: true, plan: { modeNeedsProtocol: 'no-questions' } })
    expect(SPAWN_SPECS.opencode!.assignId).toBeUndefined()
  })
  test('OPENCODE.PAPÉIS: the briefing is a context file named by OPENCODE_CONFIG_CONTENT "instructions", prompt or not; the prompt stays the person\'s', () => {
    const context = { text: 'BRIEF', block: '<b>BRIEF</b>', dir: '/data/session-context/s1' }
    for (const prompt of ['go', undefined]) {
      const r = planSpawn({ harness: 'opencode', cwd: '/w', ...(prompt ? { prompt } : {}), context })
      if (!r.ok) throw new Error('plan')
      expect(r.plan.contextVia).toBe('files')
      expect(r.plan.contextFile).toEqual({ dir: '/data/session-context/s1', name: 'AGENTS.md', text: 'BRIEF' })
      expect(JSON.parse(r.plan.env!.OPENCODE_CONFIG_CONTENT!)).toEqual({ instructions: ['/data/session-context/s1/AGENTS.md'] })
      expect(r.plan.argv.join(' ')).not.toContain('BRIEF')
      if (prompt) expect(r.plan.argv.slice(-2)).toEqual(['--prompt', 'go'])
    }
    // a reopen carries no new briefing (the conversation already has it)
    expect(planSpawn({ harness: 'opencode', cwd: '/w', resumeId: ID, context })).toEqual({ ok: true, plan: { argv: ['opencode', '--session', ID], conversationId: ID } })
  })
})
