import { describe, expect, test } from 'bun:test'
import { diffCounts, fmtMs, hasMcpVerb, isBrowserStep, MIN_STEP_MS, outputLabel, stripOf, runCounts, runLabel, runsOf, fmtSpan, groupConsecutive, silentToolRuns, groupPerExchange, groupSpanMs, kindOf, stepObject, toolLabel, toolDisplayName, markTrailingRunning, objectOf, stepVerb, stepsOfTurn, summarize, type ActivityKind, type ActivityStep, type TurnLike } from './toolActivity'

describe('kindOf — one rule for every harness', () => {
  test.each([
    // claude (shared vocabulary)
    [{ name: 'Bash' }, 'run'], [{ name: 'Read' }, 'read'], [{ name: 'Write' }, 'write'], [{ name: 'Agent' }, 'delegate'],
    // gemini / agy / copilot through `canonical`
    [{ name: 'run_shell_command', canonical: 'Bash' }, 'run'], [{ name: 'view_file', canonical: 'Read' }, 'read'],
    [{ name: 'replace_file_content', canonical: 'Edit' }, 'edit'],
    // harness names the shared map lacks (measured 2026-10-16)
    [{ name: 'exec' }, 'run'], [{ name: 'rg' }, 'search'], [{ name: 'apply_patch' }, 'edit'],
    [{ name: 'google_web_search' }, 'web'], [{ name: 'save_memory' }, 'memory'], [{ name: 'invoke_subagent' }, 'delegate'],
    // ACP kinds, as an ACP-driven harness (OpenCode) passes them through `canonical` — the print that read
    // "execute, execute +6": the kind was unknown, so every step was 'other' and showed only its name
    [{ name: 'execute', canonical: 'execute' }, 'run'], [{ name: 'bash', canonical: 'execute' }, 'run'],
    [{ name: 'read', canonical: 'read' }, 'read'], [{ name: 'edit', canonical: 'edit' }, 'edit'],
    [{ name: 'delete', canonical: 'delete' }, 'edit'], [{ name: 'move', canonical: 'move' }, 'edit'],
    [{ name: 'grep', canonical: 'search' }, 'search'], [{ name: 'webfetch', canonical: 'fetch' }, 'web'],
    [{ name: 'think', canonical: 'think' }, 'plan'],
    // MCP in both spellings
    [{ name: 'mcp__agentistics__agentistics_tasks' }, 'mcp'], [{ name: 'mcp_agentistics_agentistics_tasks' }, 'mcp'],
  ] as const)('%o → %s', (call, kind) => expect(kindOf(call)).toBe(kind))

  test('an unknown tool is kept as itself, never dropped', () => {
    expect(kindOf({ name: 'frobnicate' })).toBe('other')
    expect(objectOf({ name: 'frobnicate' }, 'other')).toBe('Frobnicate')
  })
  test('a codex exec that is a patch is an edit of the patched file', () => {
    const c = { name: 'exec', detail: 'apply_patch *** Begin Patch\n*** Update File: src/a/b.ts' }
    expect(kindOf(c)).toBe('edit')
    expect(objectOf(c, 'edit')).toBe('b.ts')
  })
  test('a write under a memory directory is a memory, titled', () => {
    const c = { name: 'Edit', detail: '/home/u/.claude/projects/x/memory/agentask-name.md' }
    expect(kindOf(c)).toBe('memory')
    expect(objectOf(c, 'memory')).toBe('Agentask name')
  })
})

describe('summarize', () => {
  const t: TurnLike = { role: 'assistant', text: '', tools: [
    { name: 'Read', detail: 'a.ts' }, { name: 'Write', detail: 'b.md' },
    { name: 'Edit', detail: '/m/memory/x.md' }, { name: 'Edit', detail: '/m/memory/y.md' }, { name: 'Edit', detail: '/m/memory/z.md' },
  ] }
  test('what changed comes first; done reads in the past', () => {
    expect(summarize(stepsOfTurn(t), false, true)).toBe('Criou um arquivo, atualizou 3 memórias e leu um arquivo')
    expect(summarize(stepsOfTurn(t), false, false)).toBe('Created a file, updated 3 memories and read a file')
  })
  test('running reads in the gerund (the owner’s wording)', () => {
    expect(summarize(stepsOfTurn({ ...t, pending: true }), true, true)).toBe('Criando um arquivo, atualizando 3 memórias e lendo um arquivo')
  })
  test('more than three kinds collapse into a count', () => {
    const many: TurnLike = { role: 'assistant', text: '', tools: [{ name: 'Write' }, { name: 'Bash' }, { name: 'Grep' }, { name: 'Read' }, { name: 'Read' }] }
    expect(summarize(stepsOfTurn(many), false, true)).toBe('Criou um arquivo, executou um comando, fez uma busca e mais 2 ações')
  })
})

describe('steps and groups', () => {
  const turns: TurnLike[] = [
    { role: 'user', at: '2026-10-16T14:00:00Z', text: 'go' },
    { role: 'assistant', at: '2026-10-16T14:00:05Z', text: 'ok', tools: [{ name: 'Read', detail: 'a' }] },
    { role: 'assistant', at: '2026-10-16T14:00:20Z', text: '', tools: [{ name: 'Bash', detail: 'x', failed: true }] },
    { role: 'assistant', at: '2026-10-16T14:01:25Z', text: 'done' },
  ]
  test('B groups the calls between two sentences, timed to the next sentence', () => {
    const items = groupConsecutive(turns)
    expect(items.map(i => i.type)).toEqual(['turn', 'turn', 'activity', 'turn'])
    const g = items[2]!.type === 'activity' ? items[2]!.group : null
    expect(g!.steps.map(s => s.status)).toEqual(['done', 'error'])
    expect(g!.endedAt).toBe('2026-10-16T14:01:25Z')
  })
  test('A puts ONE group right after the person, before what was said', () => {
    expect(groupPerExchange(turns).map(i => i.type)).toEqual(['turn', 'activity', 'turn', 'turn'])
  })
  test('the last call of a pending turn is the running one', () => {
    const s = stepsOfTurn({ role: 'assistant', text: '', pending: true, tools: [{ name: 'Read' }, { name: 'Bash' }] })
    expect(s.map(x => x.status)).toEqual(['done', 'running'])
  })
  test('fmtSpan', () => {
    expect(fmtSpan(80_000)).toBe('1 min 20 s')
    expect(fmtSpan(45_000)).toBe('45 s')
    expect(fmtSpan(null)).toBeNull()
  })
})

describe('CHAT.ACTIVITY wiring', () => {
  type G = import('./toolActivity').ActivityGroup
  const groupOf = (i: unknown) => (i as { type: 'activity'; group: G }).group
  const t = (over: Partial<TurnLike>): TurnLike => ({ role: 'assistant', text: '', ...over })
  const turns: TurnLike[] = [
    t({ role: 'user', text: 'go', at: '2026-10-16T10:00:00Z' }),
    t({ text: 'vou ler', at: '2026-10-16T10:00:05Z' }),
    t({ at: '2026-10-16T10:00:10Z', tools: [{ name: 'Read', detail: '/a/x.ts' }, { name: 'Bash', detail: 'ls' }] }),
    t({ at: '2026-10-16T10:01:30Z', tools: [{ name: 'Write', detail: '/a/y.ts' }] }),
    t({ text: 'pronto', at: '2026-10-16T10:01:40Z' }),
  ]

  test('consecutive tool turns between two texts are one group, with its span', () => {
    const items = groupConsecutive(turns)
    expect(items.map(i => i.type)).toEqual(['turn', 'turn', 'activity', 'turn'])
    const g = groupOf(items[2])
    expect(g.steps).toHaveLength(3)
    expect(fmtSpan(groupSpanMs(g, 0))).toBe('1 min 30 s')
  })

  test('summary reads in the past when done, the gerund while running, in pt and en', () => {
    const g = groupOf(groupConsecutive(turns)[2])
    expect(summarize(g.steps, false, true)).toBe('Criou um arquivo, executou um comando e leu um arquivo')
    expect(summarize(g.steps, false, false)).toBe('Created a file, ran a command and read a file')
    expect(summarize(g.steps, true, true)).toBe('Criando um arquivo, executando um comando e lendo um arquivo')
  })

  test('live → collapsed: the trailing run is running only while the session works', () => {
    const open = groupConsecutive(turns.slice(0, 4))
    const live = markTrailingRunning(open, true)
    const done = markTrailingRunning(open, false)
    const gl = groupOf(live[live.length - 1])
    const gd = groupOf(done[done.length - 1])
    expect(gl.running).toBe(true)
    expect(gl.steps.map(s => s.status)).toEqual(['done', 'done', 'running'])
    expect(gl.endedAt).toBeUndefined()
    expect(gd.running).toBe(false)
    expect(markTrailingRunning(groupConsecutive(turns), true).at(-1)?.type).toBe('turn')
  })

  test('a failed step renders "Falhou"/"Failed" (TODO engine: readers do not set tools[].failed yet)', () => {
    const steps = stepsOfTurn(t({ tools: [{ name: 'Bash', detail: 'false', failed: true }] }))
    expect(steps[0]!.status).toBe('error')
    expect(stepVerb(steps[0]!, true)).toBe('Falhou')
    expect(stepVerb(steps[0]!, false)).toBe('Failed')
  })

  test('every harness name resolves to a kind (claude, codex, gemini, copilot, agy, kimi)', () => {
    const calls = [
      { name: 'Bash' }, { name: 'exec' }, { name: 'run_shell_command', canonical: 'Bash' },
      { name: 'rg' }, { name: 'search_web' }, { name: 'Read' },
    ]
    expect(calls.map(kindOf)).toEqual(['run', 'run', 'run', 'search', 'web', 'read'])
  })
})

describe('CHAT.ACTIVITY fix r1', () => {
  const mk = (at: string, ref: string, pending = false): TurnLike => ({ at, role: 'assistant', text: '', pending, tools: [{ name: 'Bash', detail: 'ls', ref }] })
  const user: TurnLike = { at: '2026-10-16T10:00:00Z', role: 'user', text: 'go' }

  test('not working: a pending trailing run is collapsed — no running step, no spinner flag', () => {
    const items = markTrailingRunning(groupConsecutive([user, mk('2026-10-16T10:00:01Z', 'a', true)]), false)
    const g = (items.at(-1) as { type: 'activity'; group: import('./toolActivity').ActivityGroup }).group
    expect(g.running).toBe(false)
    expect(g.steps.map(s => s.status)).toEqual(['unfinished'])
    expect(stepVerb(g.steps[0]!, false)).toBe('No result')
  })

  test('group keys are stable when earlier messages load (window shift)', () => {
    const base = [user, mk('2026-10-16T10:00:01Z', 'a'), mk('2026-10-16T10:00:02Z', 'b')]
    const older: TurnLike[] = [{ at: '2026-10-16T09:00:00Z', role: 'user', text: 'earlier' }, { at: '2026-10-16T09:00:01Z', role: 'assistant', text: 'hi' }]
    const keys = (ts: TurnLike[]) => groupConsecutive(ts).filter(i => i.type === 'activity').map(i => (i as { group: { key: string } }).group.key)
    expect(keys([...older, ...base])).toEqual(keys(base))
  })

  test('compacting after tools: treated as not working, the last tool is not running', () => {
    const items = markTrailingRunning(groupConsecutive([user, mk('2026-10-16T10:00:01Z', 'a', true)]), false)
    expect(JSON.stringify(items)).not.toContain('"status":"running"')
  })
})


describe('CHAT.ACTIVITY P3 — generic tool grammar', () => {
  const cases = ([true, false] as const).flatMap(pt => [true, false].flatMap(running =>
    [0, 1, 2].flatMap(commands => [0, 1, 2].flatMap(mcp => [0, 1, 2].map(other => {
      const calls = [
        ...Array.from({ length: commands }, () => ({ name: 'Bash' })),
        ...Array.from({ length: mcp }, () => ({ name: 'mcp__test__call' })),
        ...Array.from({ length: other }, () => ({ name: 'unknown_tool' })),
      ]
      // Explicit singular/plural wording, including a generic-only run and an empty run.
      const runWords = pt
        ? (running ? ['', 'executando um comando', 'executando 2 comandos'] : ['', 'executou um comando', 'executou 2 comandos'])
        : (running ? ['', 'running a command', 'running 2 commands'] : ['', 'ran a command', 'ran 2 commands'])
      const mcpWords = pt
        ? (running ? ['', 'usando uma ferramenta MCP', 'usando 2 ferramentas MCP'] : ['', 'usou uma ferramenta MCP', 'usou 2 ferramentas MCP'])
        : (running ? ['', 'using an MCP tool', 'using 2 MCP tools'] : ['', 'used an MCP tool', 'used 2 MCP tools'])
      const genericWords = commands + mcp > 0
        ? (pt ? ['', 'mais 1 ferramenta', 'mais 2 ferramentas'] : ['', '1 other tool', '2 other tools'])
        : pt
          ? (running ? ['', 'usando uma ferramenta', 'usando 2 ferramentas'] : ['', 'usou uma ferramenta', 'usou 2 ferramentas'])
          : (running ? ['', 'using a tool', 'using 2 tools'] : ['', 'used a tool', 'used 2 tools'])
      const phrases = [runWords[commands], mcpWords[mcp], genericWords[other]].filter(Boolean) as string[]
      const joined = phrases.length < 2 ? (phrases[0] ?? '')
        : phrases.length === 2 ? phrases.join(pt ? ' e ' : ' and ')
          : `${phrases[0]}, ${phrases[1]} ${pt ? 'e' : 'and'} ${phrases[2]}`
      return { pt, running, commands, mcp, other, calls, expected: joined ? joined[0]!.toUpperCase() + joined.slice(1) : '' }
    })))))

  test.each(cases)('$pt / $running: $commands commands, $mcp MCP, $other generic', ({ pt, running, calls, expected }) => {
    const steps = stepsOfTurn({ role: 'assistant', text: '', tools: calls })
    expect(summarize(steps, running, pt)).toBe(expected)
  })

  test.each([
    [true, 'Criou um arquivo, executou um comando, fez uma busca, mais 2 ações e mais 2 ferramentas'],
    [false, 'Created a file, ran a command, ran a search, 2 more actions and 2 other tools'],
  ] as const)('generic counts survive the phrase limit (%s)', (pt, expected) => {
    const steps = stepsOfTurn({ role: 'assistant', text: '', tools: [
      { name: 'Write' }, { name: 'Bash' }, { name: 'Grep' }, { name: 'Read' }, { name: 'Read' },
      { name: 'unknown_tool' }, { name: 'another_tool' },
    ] })
    expect(summarize(steps, false, pt)).toBe(expected)
  })
})

describe('CHAT.ACTIVITY P3 — step verbs', () => {
  const words: [ActivityKind, string, string, string, string][] = [
    ['read', 'Leu', 'Read', 'Lendo', 'Reading'],
    ['edit', 'Editou', 'Edited', 'Editando', 'Editing'],
    ['write', 'Criou', 'Created', 'Criando', 'Creating'],
    ['run', 'Executou', 'Ran', 'Executando', 'Running'],
    ['search', 'Buscou', 'Searched', 'Buscando', 'Searching'],
    ['web', 'Consultou', 'Looked up', 'Consultando', 'Looking up'],
    ['memory', 'Atualizou memória', 'Memory updated', 'Atualizando memória', 'Updating memory'],
    ['delegate', 'Delegou', 'Delegated', 'Delegando', 'Delegating'],
    ['plan', 'Atualizou o plano', 'Plan updated', 'Atualizando o plano', 'Updating the plan'],
    ['skill', 'Carregou skill', 'Skill loaded', 'Carregando skill', 'Loading skill'],
    ['mcp', 'Usou', 'Used', 'Usando', 'Using'],
    ['other', 'Usou', 'Used', 'Usando', 'Using'],
  ]
  test.each(words)('%s uses active past in pt and preserves en', (kind, pastPt, pastEn, doingPt, doingEn) => {
    const step: ActivityStep = { kind, name: kind, object: 'target', status: 'done' }
    expect(stepVerb(step, true)).toBe(pastPt)
    expect(stepVerb(step, false)).toBe(pastEn)
    expect(stepVerb({ ...step, status: 'running' }, true)).toBe(doingPt)
    expect(stepVerb({ ...step, status: 'running' }, false)).toBe(doingEn)
    expect(stepVerb({ ...step, status: 'unfinished' }, true)).toBe('Sem resultado')
    expect(stepVerb({ ...step, status: 'unfinished' }, false)).toBe('No result')
    expect(stepVerb({ ...step, status: 'error' }, true)).toBe('Falhou')
    expect(stepVerb({ ...step, status: 'error' }, false)).toBe('Failed')
  })
})

describe('CHAT.ACTIVITY P3 — patch targets across harnesses', () => {
  test.each([
    ['apply_patch', undefined, '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch', 'a.ts'],
    ['apply_patch', 'Edit', '*** Begin Patch\n*** Add File: src/new file.ts\n+content\n*** End Patch', 'new file.ts'],
    ['apply_patch', undefined, '*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch', 'old.ts'],
    ['apply_patch', undefined, '*** Begin Patch\r\n*** Update File: src/a.ts\r\n*** Add File: src/b.ts\r\n*** Delete File: src/c.ts\r\n*** Update File: src/a.ts\r\n*** End Patch', 'a.ts, b.ts, c.ts'],
    ['exec', undefined, "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** End Patch\nPATCH", 'a.ts, b.ts'],
    ['apply_patch', undefined, undefined, 'Edit'],
    ['Edit', undefined, '/repo/src/plain.ts', 'plain.ts'],
  ] as const)('%s / %s extracts %s', (name, canonical, detail, expected) => {
    const step = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name, canonical, detail }] })[0]!
    expect(step.kind).toBe('edit')
    expect(step.object).toBe(expected)
    expect(step.detail).toBe(detail)
    for (const pt of [true, false]) {
      expect(stepVerb(step, pt)).toBe(pt ? 'Editou' : 'Edited')
    }
  })
})

describe('CHAT.ACTIVITY P3 — unanswered steps are separate from completed activity', () => {
  test.each([
    [false, false, 0, 1, '1 step without a result'],
    [true, false, 0, 1, '1 passo sem resultado'],
    [false, false, 0, 2, '2 steps without a result'],
    [true, false, 0, 2, '2 passos sem resultado'],
    [false, false, 1, 1, 'Read a file · 1 step without a result'],
    [true, false, 1, 1, 'Leu um arquivo · 1 passo sem resultado'],
    [false, false, 2, 2, 'Read 2 files · 2 steps without a result'],
    [true, false, 2, 2, 'Leu 2 arquivos · 2 passos sem resultado'],
    [false, true, 1, 1, 'Reading a file · 1 step without a result'],
    [true, true, 1, 1, 'Lendo um arquivo · 1 passo sem resultado'],
  ] as const)('%s / running %s / %s read / %s unanswered', (pt, running, reads, unanswered, expected) => {
    const steps = stepsOfTurn({ role: 'assistant', text: '', tools: Array.from({ length: reads }, () => ({ name: 'Read' })) })
    const pending: ActivityStep[] = Array.from({ length: unanswered }, () => ({ kind: 'run', name: 'Bash', object: 'ls', status: 'unfinished' }))
    expect(summarize([...steps, ...pending], running, pt)).toBe(expected)
  })

  test.each([
    [true, 'Usou uma ferramenta MCP · 1 passo sem resultado'],
    [false, 'Used an MCP tool · 1 step without a result'],
  ] as const)('unfinished generic tool does not inflate other-tool counts (%s)', (pt, expected) => {
    const steps = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'mcp__test__call' }, { name: 'unknown_tool' }], pending: true })
    const items = markTrailingRunning([{ type: 'activity', group: { key: 'pending', steps, running: true } }], false)
    const group = (items[0] as { type: 'activity'; group: import('./toolActivity').ActivityGroup }).group
    expect(summarize(group.steps, group.running, pt)).toBe(expected)
  })
})

describe('silentToolRuns — a reply that only used tools still shows, with the activity line off', () => {
  const u = (text: string, at: string): TurnLike => ({ role: 'user', text, at })
  const a = (text: string, at: string, tools?: { name: string; ref?: string }[]): TurnLike => ({ role: 'assistant', text, at, ...(tools ? { tools } : {}) })
  test('an exchange with tools and no sentence gets one group, at its last tool turn', () => {
    const turns = [u('run it', 't1'), a('', 't2', [{ name: 'bash', ref: 'c1' }]), a('', 't3', [{ name: 'read', ref: 'c2' }])]
    const runs = silentToolRuns(turns)
    expect([...runs.keys()]).toEqual([2])
    expect(runs.get(2)!.steps.map(s => s.name)).toEqual(['bash', 'read'])
    expect(runs.get(2)!.running).toBe(false)
  })
  test('an exchange that said something is left to its sentence', () => {
    expect(silentToolRuns([u('q', 't1'), a('', 't2', [{ name: 'bash' }]), a('done', 't3')]).size).toBe(0)
  })
  test('each exchange is judged on its own', () => {
    const turns = [u('a', 't1'), a('', 't2', [{ name: 'bash' }]), u('b', 't3'), a('ok', 't4', [{ name: 'bash' }])]
    expect([...silentToolRuns(turns).keys()]).toEqual([1])
  })
  test('the last exchange waits while the session is still working', () => {
    const turns = [u('a', 't1'), a('', 't2', [{ name: 'bash' }])]
    expect(silentToolRuns(turns, true).size).toBe(0)
    expect(silentToolRuns(turns, false).size).toBe(1)
  })
})

describe('CHAT.TOOL-TEMPO — execution time, not idle waiting; readable names', () => {
  const at = (iso: string) => `2026-11-29T${iso}Z`
  test('a person\'s next message after a run does not stretch its duration', () => {
    const turns: TurnLike[] = [
      { role: 'user', at: at('22:00:00'), text: 'go' },
      { role: 'assistant', at: at('22:00:05'), text: '', tools: [{ name: 'exec_command', canonical: 'Bash', detail: 'ls' }] },
      { role: 'user', at: at('22:12:36'), text: 'e agora?' },
    ]
    const g = groupConsecutive(turns).find(i => i.type === 'activity')
    expect(g?.type === 'activity' && groupSpanMs(g.group, 0)).toBeNull()
  })
  test('a run is timed up to the assistant sentence that follows it, not past a person', () => {
    const turns: TurnLike[] = [
      { role: 'assistant', at: at('22:00:00'), text: '', tools: [{ name: 'Read', detail: 'a' }] },
      { role: 'assistant', at: at('22:00:20'), text: '', tools: [{ name: 'Bash', detail: 'x' }] },
      { role: 'user', at: at('22:30:00'), text: 'oi' },
    ]
    const g = groupConsecutive(turns)[0]!
    expect(g.type === 'activity' && fmtSpan(groupSpanMs(g.group, 0))).toBe('20 s')
  })
  test('per-exchange grouping ends at the last assistant turn, not the next person', () => {
    const turns: TurnLike[] = [
      { role: 'user', at: at('22:00:00'), text: 'go' },
      { role: 'assistant', at: at('22:00:05'), text: '', tools: [{ name: 'Read', detail: 'a' }] },
      { role: 'assistant', at: at('22:00:35'), text: '', tools: [{ name: 'Read', detail: 'b' }] },
      { role: 'user', at: at('22:45:00'), text: 'oi' },
    ]
    const g = groupPerExchange(turns).find(i => i.type === 'activity')!
    expect(g.type === 'activity' && fmtSpan(groupSpanMs(g.group, 0))).toBe('30 s')
  })
  test('the shared Claude-vocabulary names read in portuguese, and an mcp tool keeps its server', () => {
    const pt: Record<string, string> = {
      Read: 'Leitura', view_file: 'Leitura', Edit: 'Edição', MultiEdit: 'Edição', NotebookEdit: 'Edição', Write: 'Escrita',
      Grep: 'Busca', Glob: 'Arquivos', LS: 'Arquivos', TodoWrite: 'Lista de tarefas', WebFetch: 'Página web',
      WebSearch: 'Busca na web', Task: 'Subagente', Agent: 'Subagente', Skill: 'Habilidade',
    }
    for (const [name, label] of Object.entries(pt)) {
      expect(toolLabel(name, true)).toBe(label)
      expect(toolLabel(name, true)).not.toBe(name)
    }
    expect(toolLabel('Read', false)).toBe('Read')
    expect(toolDisplayName('mcp__agentistics__agentistics_task', true)).toBe('agentistics · Tarefa')
    expect(toolDisplayName('mcp_playwright_browser_click', false)).toBe('playwright · Browser click')
    expect(toolDisplayName('Grep', true)).toBe('Busca')
  })
  test('readable names for internal tool names, pt and en, with a generic fallback', () => {
    expect(toolLabel('exec_command', true)).toBe('Comando')
    expect(toolLabel('exec_command', false)).toBe('Command')
    expect(toolLabel('agentistics_task', true)).toBe('Tarefa')
    expect(toolLabel('mcp__agentistics__agentistics_task', false)).toBe('Task')
    expect(toolLabel('mcp__foo__some_odd_tool', false)).toBe('Some odd tool')
    const [s] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'agentistics_task' }] })
    expect(stepObject(s!, true)).toBe('Tarefa')
    expect(stepObject(s!, false)).toBe('Task')
    expect(JSON.stringify(stepObject(s!, true))).not.toContain('_')
    const [c] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'exec_command', canonical: 'Bash' }] })
    expect(stepObject(c!, false)).toBe('Command')
  })
  test('an MCP step shows its server beside the readable tool, in both languages', () => {
    const [m] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'mcp__agentistics__agentistics_task_comment' }] })
    // A tool with its own verb names only where it ran (the verb already says "commented on task").
    expect(stepVerb(m!, true)).toBe('Comentou na tarefa')
    expect(stepVerb(m!, false)).toBe('Commented on task')
    expect(stepObject(m!, true)).toBe('agentistics · task_comment')
    expect(stepObject(m!, false)).toBe('agentistics · task_comment')
    // …and an MCP tool with no known verb keeps the generic "Used" and the readable tool name.
    const [g] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'mcp__agentistics__agentistics_task_edit' }] })
    expect(stepVerb(g!, true)).toBe('Usou')
    expect(stepObject(g!, true)).toBe('agentistics · Edição da tarefa')
    expect(stepObject(g!, false)).toBe('agentistics · Task edit')
    const [c] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'mcp_notion_fetch' }] })
    expect(stepObject(c!, false)).toBe('notion · Fetch')
  })
  test('step.object is language-neutral: English at rest, Portuguese only through stepObject', () => {
    const [s] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'exec_command', canonical: 'Bash' }] })
    expect(s!.object).toBe('Command')
    expect(stepObject(s!, true)).toBe('Comando')
  })
  test('KillShell reads as stopping a command, not as a command', () => {
    const [k] = stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'KillShell' }] })
    expect(stepObject(k!, true)).toBe('Encerrar comando')
    expect(stepObject(k!, false)).toBe('Stop command')
  })
})

describe('runsOf — consecutive runs by kind (CHAT.LINHA-DE-ACOES)', () => {
  const t0 = Date.parse('2026-12-23T10:00:00Z')
  const at = (s: number) => new Date(t0 + s * 1000).toISOString()
  const turn = (s: number, name: string, extra: Record<string, unknown> = {}): TurnLike => ({ role: 'assistant', text: '', at: at(s), tools: [{ name, ...extra }] })
  const grp = (turns: TurnLike[], over: Partial<import('./toolActivity').ActivityGroup> = {}): import('./toolActivity').ActivityGroup =>
    ({ key: 'g', steps: turns.flatMap(stepsOfTurn), running: false, startedAt: at(0), endedAt: at(20), ...over })

  test('consecutive steps of one kind are one run, in chronological order', () => {
    const runs = runsOf(grp([turn(0, 'Read'), turn(2, 'Read'), turn(5, 'Bash')]), t0)
    expect(runs.map(r => [r.kind, r.steps.length])).toEqual([['read', 2], ['run', 1]])
  })
  test('a kind that comes back later opens a NEW run — never merged with the earlier one', () => {
    const runs = runsOf(grp([turn(0, 'Read'), turn(1, 'Bash'), turn(2, 'Read')]), t0)
    expect(runs.map(r => r.kind)).toEqual(['read', 'run', 'read'])
  })
  test('a step lasts until the next one starts; the last one until the group ended', () => {
    const [r1, r2] = runsOf(grp([turn(0, 'Read'), turn(3, 'Bash')]), t0)
    expect(r1!.steps[0]!.ms).toBe(3000)
    expect(r2!.steps[0]!.ms).toBe(17000)
    expect(r1!.ms).toBe(3000)
  })
  test('while running the last step lasts until now', () => {
    const [r] = runsOf(grp([turn(0, 'Bash')], { running: true }), t0 + 4000)
    expect(r!.steps[0]!.ms).toBe(4000)
  })
  test('a step gap under 100 ms, or none, is null; exactly 100 ms is real (the threshold, both sides)', () => {
    expect(MIN_STEP_MS).toBe(100)
    expect(runsOf(grp([turn(0, 'Read'), turn(0.099, 'Read')]), t0)[0]!.steps[0]!.ms).toBeNull()
    expect(runsOf(grp([turn(0, 'Read'), turn(0.1, 'Read')]), t0)[0]!.steps[0]!.ms).toBe(100)
    expect(runsOf(grp([turn(0, 'Read'), turn(0.101, 'Read')]), t0)[0]!.steps[0]!.ms).toBe(101)
  })
  test('any gap of 1–99 ms is null by the MIN_STEP_MS threshold alone (the timestamps differ, so the shared-turn rule is not what answers)', () => {
    for (const s of [0.001, 0.05, 0.099]) {
      const [r] = runsOf(grp([turn(1, 'Read'), turn(1 + s, 'Read')], { endedAt: at(1 + s) }), t0)
      expect(r!.steps[0]!.ms).toBeNull()
    }
  })
  test('a gap of 0 (same timestamp) is null — never "0 ms" on screen', () => {
    const [r] = runsOf(grp([turn(1, 'Read'), turn(1, 'Read')], { endedAt: at(1) }), t0)
    expect(r!.steps.map(t => t.ms)).toEqual([null, null])
    expect(r!.ms).toBeNull()
    expect(fmtMs(r!.steps[0]!.ms)).toBeNull()
  })
  test('several calls in ONE turn share a single timestamp: none of them gets a time (never a fake split)', () => {
    const one: TurnLike = { role: 'assistant', text: '', at: at(2), tools: [{ name: 'Read' }, { name: 'Grep' }, { name: 'Bash' }] }
    const runs = runsOf(grp([turn(0, 'Read'), one, turn(8, 'Edit')]), t0)
    const ms = runs.flatMap(r => r.steps.map(t => t.ms))
    // The call before it lasts until the turn starts; the three of the shared turn have no time; the last one lasts until the group ended.
    expect(ms).toEqual([2000, null, null, null, 12000])
  })
  test('no clock, or under 100 ms, is null — never 0', () => {
    const noClock = runsOf({ key: 'g', steps: stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'Read' }] }), running: false }, t0)
    expect(noClock[0]!.steps[0]!.ms).toBeNull()
    expect(noClock[0]!.ms).toBeNull()
    expect(runsOf(grp([turn(0, 'Read'), turn(0.05, 'Read')]), t0)[0]!.steps[0]!.ms).toBeNull()
  })
  test('an MCP run of TWO servers is not labelled with either of them', () => {
    const runs = runsOf(grp([turn(0, 'mcp__agentistics__agentistics_task_comment'), turn(1, 'mcp__notion__notion_fetch')]), t0)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.server).toBeUndefined()
    expect(runLabel(runs[0]!, true)).toBe('MCP')
    const same = runsOf(grp([turn(0, 'mcp__notion__notion_fetch'), turn(1, 'mcp__notion__notion_search')]), t0)
    expect(runLabel(same[0]!, false)).toBe('MCP notion')
  })
  test('a browser tool with a verb the browser vocabulary does not know is an ordinary MCP step, not NAVEGADOR', () => {
    const [s] = stepsOfTurn(turn(0, 'mcp__agentistics__agentistics_browser_frobnicate'))
    expect(isBrowserStep(s!)).toBe(false)
    const [r] = runsOf(grp([turn(0, 'mcp__agentistics__agentistics_browser_frobnicate')]), t0)
    expect(r!.browser).toBe(false)
    expect(runLabel(r!, true)).toBe('MCP agentistics')
    expect(summarize([s!], false, true)).not.toContain('navegador')
    const [k] = stepsOfTurn(turn(0, 'mcp__agentistics__agentistics_browser_click'))
    expect(isBrowserStep(k!)).toBe(true)
  })
  test('the strip: one segment per step, in order, wider for the longer one; a step with no time keeps a floor', () => {
    const g = grp([turn(0, 'Read'), turn(1, 'Bash'), turn(1, 'Bash'), turn(11, 'Edit', { failed: true })], { endedAt: at(20) })
    const seg = stripOf(g, t0)
    expect(seg.map(s => s.kind)).toEqual(['read', 'run', 'run', 'edit'])
    expect(seg.map(s => s.status)).toEqual(['done', 'done', 'done', 'error'])
    expect(seg[0]!.weight).toBe(1000)
    expect(seg[3]!.weight).toBe(9000)
    // the two Bash calls share a turn → no time → the floor (5 % of the longest known step), never 0
    expect(seg[1]!.weight).toBe(450)
    expect(seg[2]!.weight).toBe(450)
    expect(stripOf({ key: 'g', steps: [], running: false }, t0)).toEqual([])
    // nothing timed at all → equal floors of 1
    const flat = stripOf({ key: 'g', steps: stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: 'Read' }, { name: 'Bash' }] }), running: false }, t0)
    expect(flat.map(s => s.weight)).toEqual([1, 1])
  })
  test('the summary always names the browser, even when the IMPACT order would fold it into "N more"', () => {
    const calls = (names: string[]) => names.flatMap(n => stepsOfTurn({ role: 'assistant', text: '', tools: [{ name: n }] }))
    const B = 'mcp__agentistics__agentistics_browser_'
    const steps = calls(['Edit', 'Agent', 'Bash', B + 'click', B + 'navigate', 'Read', 'Read', 'Grep'])
    expect(summarize(steps, false, true)).toBe('Editou um arquivo, delegou uma tarefa, executou um comando, usou o navegador (2 ações) e mais 3 ações')
    expect(summarize(steps, false, false)).toBe('Edited a file, delegated a task, ran a command, used the browser (2 actions) and 3 more actions')
    // without a browser the cut is unchanged
    expect(summarize(calls(['Edit', 'Agent', 'Bash', 'Read', 'Grep']), false, false)).toBe('Edited a file, delegated a task, ran a command and 2 more actions')
  })
  test('a command that prints a pass count says it; otherwise the plain word', () => {
    expect(outputLabel('run', true, ' 2 pass\n 0 fail')).toBe('2 passaram')
    expect(outputLabel('run', false, 'Tests: 12 passed, 1 failed')).toBe('12 passed')
    expect(outputLabel('run', true, '1 pass')).toBe('1 passou')
    expect(outputLabel('run', true, 'done')).toBe('saída')
    expect(outputLabel('run', false, undefined)).toBe('output')
    expect(outputLabel('read', true, '3 pass')).toBe('conteúdo')
  })
  test('hasMcpVerb: only the known tools of a non-browser MCP call', () => {
    const [m] = stepsOfTurn(turn(0, 'mcp__agentistics__agentistics_task_comment'))
    const [o] = stepsOfTurn(turn(0, 'mcp__foo__bar'))
    const [b] = stepsOfTurn(turn(0, 'mcp__agentistics__agentistics_browser_click'))
    expect([hasMcpVerb(m!), hasMcpVerb(o!), hasMcpVerb(b!)]).toEqual([true, false, false])
  })
  test('an error stays on its step and does not split the run', () => {
    const runs = runsOf(grp([turn(0, 'Bash', { failed: true }), turn(1, 'Bash')]), t0)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.steps[0]!.step.status).toBe('error')
  })
  test('an unknown tool is an `other` run that keeps its own name', () => {
    const [r] = runsOf(grp([turn(0, 'frobnicate')]), t0)
    expect(r!.kind).toBe('other')
    expect(r!.steps[0]!.step.name).toBe('frobnicate')
  })
  test('browser MCP tools head their run NAVEGADOR / Browser; other MCP names the server', () => {
    const [b] = runsOf(grp([turn(0, 'mcp__agentistics__agentistics_browser_navigate'), turn(1, 'mcp__agentistics__agentistics_browser_click')]), t0)
    expect(runLabel(b!, true)).toBe('Navegador')
    expect(runLabel(b!, false)).toBe('Browser')
    const [m] = runsOf(grp([turn(0, 'mcp__agentistics__agentistics_task_comment')]), t0)
    expect(runLabel(m!, true)).toBe('MCP agentistics')
  })
  test('browser steps and another MCP server are separate runs even back to back', () => {
    const runs = runsOf(grp([turn(0, 'mcp__agentistics__agentistics_browser_click'), turn(1, 'mcp__agentistics__agentistics_task_comment')]), t0)
    expect(runs.map(r => [r.browser, r.steps.length])).toEqual([[true, 1], [false, 1]])
  })
  test('the summary names the browser as one thing', () => {
    const b = (n: string) => ({ role: 'assistant', text: '', tools: [{ name: 'mcp__agentistics__agentistics_browser_' + n }] }) as TurnLike
    const steps = [b('navigate'), b('click'), b('snapshot'), b('click')].flatMap(stepsOfTurn)
    expect(summarize(steps, false, true)).toBe('Usou o navegador (4 ações)')
    expect(summarize(steps, true, false)).toBe('Using the browser (4 actions)')
  })
  test('counts and durations speak both languages', () => {
    const [r] = runsOf(grp([turn(0, 'Read'), turn(1.2, 'Read')], { endedAt: at(1.5) }), t0)
    expect(runCounts(r!, true)).toBe('2 ações · 1,5 s')
    expect(runCounts(r!, false)).toBe('2 actions · 1.5 s')
    expect(fmtMs(400)).toBe('400 ms')
    expect(fmtMs(null)).toBeNull()
  })
})

describe('browser tools read as browser actions', () => {
  const step = (name: string, detail: string, status: ActivityStep['status'] = 'done') => ({ ...stepsOfTurn({ role: 'assistant', text: '', tools: [{ name, detail }] })[0]!, status })
  test('verb and object, both languages, doing and done', () => {
    const click = step('mcp__agentistics__agentistics_browser_click', '“Entrar”')
    expect(stepVerb(click, true)).toBe('Clicou em')
    expect(stepVerb({ ...click, status: 'running' }, true)).toBe('Clicando em')
    expect(stepVerb(click, false)).toBe('Clicked')
    expect(stepObject(click, true)).toBe('“Entrar”')
  })
  test('a browser call with no detail keeps the tool name (byName)', () => {
    expect(stepObject(step('mcp__agentistics__agentistics_browser_snapshot', ''), false)).toContain('browser snapshot')
  })
})

describe('diffCounts (the "+12 −3" on an edit line)', () => {
  test('counts added and removed lines, ignoring file headers', () => {
    expect(diffCounts({ kind: 'edit', output: '--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-a\n+b\n+c' })).toEqual({ added: 2, removed: 1 })
  })
  test('null when unknown: no output, no diff lines, or not an edit', () => {
    expect(diffCounts({ kind: 'edit' })).toBeNull()
    expect(diffCounts({ kind: 'edit', output: 'ok' })).toBeNull()
    expect(diffCounts({ kind: 'edit', output: '--- a\n+++ b' })).toBeNull()
    expect(diffCounts({ kind: 'run', output: '+1\n-2' })).toBeNull()
  })
})
