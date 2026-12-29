/**
 * toolActivity.ts — PURE: a run of tool calls as something a person reads (CHAT.ACTIVITY, PROTOTYPE).
 *
 * Asked for directly (owner, 2026-10-16): in the session chat, a run of tool calls becomes ONE human
 * summary line — "Criando um arquivo, atualizando 3 memórias · 1 min 20 s" — and, opened, the steps
 * one per line: a grey VERB and a highlighted OBJECT ("Memória atualizada · Overview").
 *
 * Every harness, through ONE rule. The kind of a call is read off `canonical ?? name` — the shared
 * vocabulary `canonicalTool` (server, `harness-activity.ts`) already maps every harness onto — plus a
 * small table of each harness's own names that the shared map does not carry yet (codex 0.161's
 * `exec`, copilot's `rg`/`apply_patch`, gemini's `update_topic`/`save_memory`, agy's `search_web`…,
 * all measured on this machine's transcripts on 2026-10-16). A name nothing knows is NOT dropped: it
 * becomes an `other` step that says the tool's own name, the same "a mapping, never a filter" rule.
 *
 * Nothing is lost: a step carries the call's `ref`, which is what the Live feed already opens with
 * `/api/fleet/step` — the expanded card links each row there.
 */

export type ActivityKind =
  | 'read' | 'edit' | 'write' | 'run' | 'search' | 'web' | 'memory'
  | 'delegate' | 'plan' | 'skill' | 'mcp' | 'other'

export type StepStatus = 'running' | 'done' | 'error' | 'unfinished'

/** The fields of a `ChatTurn.tools` entry this module reads (plus the proposed `failed`). */
export interface ToolCallLike {
  name: string
  canonical?: string
  detail?: string
  ref?: string
  /** PROPOSED: the call's `tool_result` reported an error. Not on `ChatTurn` yet — see the options doc. */
  failed?: boolean
  /** What the call printed, already trimmed to its tail by the source (`ChatTurn.tools[].output`). */
  output?: string
}

export interface TurnLike {
  at?: string
  role: 'user' | 'assistant'
  text: string
  pending?: boolean
  tools?: ToolCallLike[]
}

export interface ActivityStep {
  kind: ActivityKind
  /** The harness's own tool name, kept for the tooltip and the raw view. */
  name: string
  /** What the step acted on, short: a file's name, a command's summary, a memory's title. */
  object: string
  /** The whole detail the transcript carried (a path, a command line). */
  detail?: string
  ref?: string
  status: StepStatus
  /** What the step printed (a command's output), when the source carried it. Shown collapsed under the row. */
  output?: string
  /** ISO of the turn that carried the call — the only clock a step has; per-step durations are differences of it. */
  at?: string
  /** `object` is the tool's own NAME (no detail carried), so a surface shows `stepObject(step, pt)` instead. */
  byName?: true
}

export interface ActivityGroup {
  key: string
  steps: ActivityStep[]
  /** ISO of the first turn in the run. */
  startedAt?: string
  /** ISO of the turn that closed the run (the next text or the next person's turn); absent while running. */
  endedAt?: string
  running: boolean
}

// ── kind ────────────────────────────────────────────────────────────────────────────────────────

/** The shared vocabulary (Claude's names, as `canonicalTool` returns them) → kind. */
const CANONICAL_KIND: Record<string, ActivityKind> = {
  Bash: 'run', BashOutput: 'run', KillShell: 'run',
  Read: 'read', NotebookRead: 'read',
  Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit',
  Write: 'write',
  Grep: 'search', Glob: 'search', LS: 'search', ToolSearch: 'search',
  WebFetch: 'web', WebSearch: 'web',
  Agent: 'delegate', Task: 'delegate',
  TodoWrite: 'plan', TaskCreate: 'plan', TaskUpdate: 'plan',
  Skill: 'skill',
}

/**
 * Harness-own names the shared map does not (yet) translate. Measured 2026-10-16: codex 0.161 calls
 * every shell `exec`; copilot `rg`, `apply_patch`, `read_bash`; gemini `glob`, `update_topic`,
 * `save_memory`, `google_web_search`, `web_fetch`; agy `search_web`, `read_url_content`,
 * `invoke_subagent`, `manage_task`. Each of these belongs in `TOOL_ALIASES` when this ships.
 */
const RAW_KIND: Record<string, ActivityKind> = {
  exec: 'run', read_bash: 'run', write_bash: 'run',
  apply_patch: 'edit', str_replace_editor: 'edit',
  rg: 'search', glob: 'search', grep: 'search',
  google_web_search: 'web', web_fetch: 'web', search_web: 'web', read_url_content: 'web',
  save_memory: 'memory',
  invoke_subagent: 'delegate',
  update_plan: 'plan', update_topic: 'plan', manage_task: 'plan',
}

/**
 * ACP's own `ToolKind` words, which an ACP-driven harness hands over in `canonical` when nothing mapped them to the shared
 * vocabulary (OpenCode over ACP: `kind: "execute"`). Without this every such step was `other` — the running row read
 * "execute, execute +6" and the finished one "Usou 8 ferramentas", saying nothing about what ran.
 */
const ACP_KIND: Record<string, ActivityKind> = {
  execute: 'run', read: 'read', edit: 'edit', delete: 'edit', move: 'edit',
  search: 'search', fetch: 'web', think: 'plan', switch_mode: 'plan',
}

const MCP = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$|^mcp_([a-z0-9-]+)_(.+)$/i

/** Most frequent kind; ties keep first appearance, including unfinished steps. */
export function activityIconKind(steps: readonly ActivityStep[]): ActivityKind {
  const counts = new Map<ActivityKind, number>()
  for (const step of steps) counts.set(step.kind, (counts.get(step.kind) ?? 0) + 1)
  let kind: ActivityKind = 'other'
  let most = 0
  for (const [candidate, count] of counts) {
    if (count > most) { kind = candidate; most = count }
  }
  return kind
}

/** Dominant MCP server, with the same count/first-appearance rule as the kind. */
export function activityMcpServer(steps: readonly ActivityStep[]): string | undefined {
  const counts = new Map<string, number>()
  for (const step of steps) {
    if (step.kind !== 'mcp') continue
    const match = MCP.exec(step.name)
    const server = (match?.[1] ?? match?.[3] ?? '').toLowerCase()
    counts.set(server, (counts.get(server) ?? 0) + 1)
  }
  let server: string | undefined
  let most = 0
  for (const [candidate, count] of counts) {
    if (count > most) { server = candidate || undefined; most = count }
  }
  return server
}

/** A path that is an assistant MEMORY rather than project code (Claude's auto-memory, agentistics leader notes). */
const MEMORY_PATH = /(^|\/)(memory|memories)\/[^/]+\.md$|\/MEMORY\.md$|(^|\/)GEMINI\.md$/

export function kindOf(call: ToolCallLike): ActivityKind {
  const name = call.canonical ?? call.name
  let kind: ActivityKind = CANONICAL_KIND[name] ?? RAW_KIND[call.name] ?? RAW_KIND[name] ?? (call.canonical ? ACP_KIND[call.canonical] : undefined) ?? (MCP.test(call.name) ? 'mcp' : 'other')
  const detail = call.detail?.trim() ?? ''
  // A codex `exec` that is a patch IS an edit: the command is the only place that says so.
  if (kind === 'run' && /^apply_patch\b/.test(detail)) kind = 'edit'
  if ((kind === 'edit' || kind === 'write') && MEMORY_PATH.test(detail)) kind = 'memory'
  return kind
}

// ── object ──────────────────────────────────────────────────────────────────────────────────────

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? p

function clip(s: string, max = 140): string {
  const line = s.trim().split('\n')[0]?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A memory's display title: its file name without `.md`, dashes as spaces, first letter up. */
function memoryTitle(p: string): string {
  const base = basename(p).replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim()
  return base ? base[0]!.toUpperCase() + base.slice(1) : p
}

/** Tool names a person should never read raw → [pt, en]. Keys are the harness's own names, lowercase. */
const TOOL_LABEL: Record<string, [string, string]> = {
  exec_command: ['Comando', 'Command'], exec: ['Comando', 'Command'], shell: ['Comando', 'Command'], bash: ['Comando', 'Command'],
  local_shell: ['Comando', 'Command'], run_command: ['Comando', 'Command'], execute: ['Comando', 'Command'],
  write_stdin: ['Entrada do comando', 'Command input'], read_bash: ['Saída do comando', 'Command output'],
  apply_patch: ['Edição', 'Edit'], read_file: ['Leitura de arquivo', 'File read'], write_file: ['Escrita de arquivo', 'File write'],
  update_plan: ['Plano', 'Plan'], web_search: ['Busca na web', 'Web search'], view_image: ['Imagem', 'Image'],
  agentistics_task: ['Tarefa', 'Task'], agentistics_tasks: ['Tarefas', 'Tasks'],
  agentistics_task_comment: ['Comentário na tarefa', 'Task comment'], agentistics_task_status: ['Status da tarefa', 'Task status'],
  agentistics_task_subtask: ['Subtarefa', 'Subtask'], agentistics_task_create: ['Nova tarefa', 'New task'],
  agentistics_task_edit: ['Edição da tarefa', 'Task edit'], agentistics_task_session: ['Sessão da tarefa', 'Task session'],
  agentistics_task_evidence: ['Evidência da tarefa', 'Task evidence'], agentistics_task_phase: ['Etapa da tarefa', 'Task step'],
  agentistics_session_message: ['Mensagem à sessão', 'Session message'], agentistics_chat_image: ['Imagem no chat', 'Chat image'], agentistics_sessions: ['Sessões', 'Sessions'],
  agentistics_session_notify: ['Aviso', 'Notification'],
  // The Nay agent's own tools (they were only named by core's English `formatToolName` before).
  agentistics_summary: ['Resumo de métricas', 'Metrics summary'], agentistics_projects: ['Projetos', 'Projects'],
  agentistics_costs: ['Análise de custos', 'Cost analysis'], agentistics_benchmark_observed: ['Leitura do Benchmark', 'Benchmark reading'],
  agentistics_get_layouts: ['Layouts', 'Layouts'], agentistics_create_layout: ['Novo layout', 'New layout'],
  agentistics_add_component: ['Adicionar componente', 'Add component'], agentistics_remove_component: ['Remover componente', 'Remove component'],
  agentistics_set_active_layout: ['Ativar layout', 'Activate layout'], agentistics_delete_layout: ['Excluir layout', 'Delete layout'],
  agentistics_build_layout: ['Montar layout', 'Build layout'], agentistics_component_catalog: ['Catálogo de componentes', 'Component catalog'],
  agentistics_export_pdf: ['Exportar PDF', 'Export PDF'], agentistics_live_delivery: ['Entregas ao vivo', 'Live deliveries'],
  // The names every harness shares (Claude's vocabulary) — a PT reader saw these raw before.
  read: ['Leitura', 'Read'], view_file: ['Leitura', 'Read'], notebookread: ['Leitura', 'Read'],
  edit: ['Edição', 'Edit'], multiedit: ['Edição', 'Edit'], notebookedit: ['Edição', 'Edit'],
  write: ['Escrita', 'Write'], grep: ['Busca', 'Search'], glob: ['Arquivos', 'Files'], ls: ['Arquivos', 'Files'],
  toolsearch: ['Busca de ferramentas', 'Tool search'],
  todowrite: ['Lista de tarefas', 'To-do list'], webfetch: ['Página web', 'Web page'], websearch: ['Busca na web', 'Web search'],
  task: ['Subagente', 'Subagent'], agent: ['Subagente', 'Subagent'], skill: ['Habilidade', 'Skill'],
  bashoutput: ['Saída do comando', 'Command output'], killshell: ['Encerrar comando', 'Stop command'],
  web_search_call: ['Busca na web', 'Web search'], exec_command_call: ['Comando', 'Command'], apply_patch_call: ['Edição', 'Edit'],
  local_shell_call: ['Comando', 'Command'], custom_tool_call: ['Ferramenta', 'Custom tool'],
}

/** A tool's name a person can read: the table above, else `mcp__x__` stripped and `_` as spaces. PURE. */
export function toolLabel(name: string, pt: boolean): string {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/i, '').replace(/^mcp_[a-z0-9-]+?_/i, '')
  const hit = TOOL_LABEL[bare.toLowerCase()] ?? TOOL_LABEL[name.toLowerCase()]
  if (hit) return pt ? hit[0] : hit[1]
  const plain = bare.replace(/[_-]+/g, ' ').trim()
  return plain ? plain[0]!.toUpperCase() + plain.slice(1) : name
}

/** The MCP server a call names (`mcp__<server>__<tool>`, or Copilot's `mcp_<server>_<tool>`), else ''. */
function mcpServerOf(name: string): string {
  const m = MCP.exec(name)
  return m?.[1] ?? m?.[3] ?? ''
}

/** A tool as a person reads it: an MCP tool keeps its server ("agentistics · Task comment"), any other is its label. PURE. */
export function toolDisplayName(name: string, pt: boolean): string {
  const label = toolLabel(name, pt)
  const server = mcpServerOf(name)
  return server ? `${server} · ${label}` : label
}

/**
 * The object text a surface shows, in the reader's language. `step.object` is the neutral form: detail text
 * (a file, a command), or — for a step known only by its tool's NAME (`byName`) — that name in ENGLISH. The
 * Portuguese is made here, at display time, and never stored on the step. An MCP step keeps its server
 * ("agentistics · Task comment"): the same server name `objectOf` has always carried.
 */
export function stepObject(step: ActivityStep, pt: boolean): string {
  if (!step.byName) return step.object
  // A tool with its own verb ("Comentou na tarefa") names only where it ran — `agentistics · task_comment` — so the verb is not said twice.
  if (hasMcpVerb(step)) { const server = mcpServerOf(step.name); const tool = mcpToolOf(step.name); return `${server} · ${tool.startsWith(`${server.toLowerCase()}_`) ? tool.slice(server.length + 1) : tool}` }
  if (step.kind === 'mcp') return toolDisplayName(step.name, pt)
  const label = toolLabel(step.name, pt)
  return step.detail ? `${label} · ${clip(step.detail, 48)}` : label
}

export function objectOf(call: ToolCallLike, kind: ActivityKind): string {
  const d = call.detail?.trim() ?? ''
  switch (kind) {
    case 'read': case 'edit': case 'write': {
      // A patch names its file inside the patch text (`*** Update File: <path>`), not as the first word.
      const patched = [...d.matchAll(/^\*\*\* (?:Update|Add|Delete) File:[ \t]*(.+?)\r?$/gm)]
        .map(match => match[1]!.trim()).filter(Boolean)
      const targets = [...new Set(patched)]
      return targets.length ? targets.map(basename).join(', ') : d ? basename(d.split(/\s+/)[0]!) : toolLabel(call.name, false)
    }
    case 'memory':
      return d ? memoryTitle(d) : toolLabel(call.name, false)
    case 'run': case 'search': case 'web': case 'delegate': case 'plan': case 'skill':
      return d ? clip(d) : toolLabel(call.name, false)
    case 'mcp': {
      if (d && browserAction(call.name)) return clip(d)
      const m = MCP.exec(call.name)
      const server = m?.[1] ?? m?.[3] ?? ''
      const tool = toolLabel(m?.[2] ?? m?.[4] ?? call.name, false)
      return server ? `${server} · ${tool}` : tool
    }
    default:
      return d ? `${toolLabel(call.name, false)} · ${clip(d, 48)}` : toolLabel(call.name, false)
  }
}

// ── words ───────────────────────────────────────────────────────────────────────────────────────

type Words = {
  /** step row, while it runs */ doing: [string, string]
  /** step row, once done */ done: [string, string]
  /** summary phrase, running — n=1 */ gerund1: [string, string]
  /** summary phrase, running — n>1, `#` is the count */ gerundN: [string, string]
  /** summary phrase, done — n=1 */ past1: [string, string]
  /** summary phrase, done — n>1 */ pastN: [string, string]
}

/** [pt, en]. Kept in ONE table so a kind cannot gain a verb in one language and not the other. */
export const ACTIVITY_WORDS: Record<ActivityKind, Words> = {
  read:     { doing: ['Lendo', 'Reading'], done: ['Leu', 'Read'],
              gerund1: ['lendo um arquivo', 'reading a file'], gerundN: ['lendo # arquivos', 'reading # files'],
              past1: ['leu um arquivo', 'read a file'], pastN: ['leu # arquivos', 'read # files'] },
  edit:     { doing: ['Editando', 'Editing'], done: ['Editou', 'Edited'],
              gerund1: ['editando um arquivo', 'editing a file'], gerundN: ['editando # arquivos', 'editing # files'],
              past1: ['editou um arquivo', 'edited a file'], pastN: ['editou # arquivos', 'edited # files'] },
  write:    { doing: ['Criando', 'Creating'], done: ['Criou', 'Created'],
              gerund1: ['criando um arquivo', 'creating a file'], gerundN: ['criando # arquivos', 'creating # files'],
              past1: ['criou um arquivo', 'created a file'], pastN: ['criou # arquivos', 'created # files'] },
  run:      { doing: ['Executando', 'Running'], done: ['Executou', 'Ran'],
              gerund1: ['executando um comando', 'running a command'], gerundN: ['executando # comandos', 'running # commands'],
              past1: ['executou um comando', 'ran a command'], pastN: ['executou # comandos', 'ran # commands'] },
  search:   { doing: ['Buscando', 'Searching'], done: ['Buscou', 'Searched'],
              gerund1: ['buscando no código', 'searching the code'], gerundN: ['fazendo # buscas', 'running # searches'],
              past1: ['fez uma busca', 'ran a search'], pastN: ['fez # buscas', 'ran # searches'] },
  web:      { doing: ['Consultando', 'Looking up'], done: ['Consultou', 'Looked up'],
              gerund1: ['consultando a web', 'looking something up'], gerundN: ['consultando # páginas', 'looking up # pages'],
              past1: ['consultou a web', 'looked something up'], pastN: ['consultou # páginas', 'looked up # pages'] },
  memory:   { doing: ['Atualizando memória', 'Updating memory'], done: ['Atualizou memória', 'Memory updated'],
              gerund1: ['atualizando uma memória', 'updating a memory'], gerundN: ['atualizando # memórias', 'updating # memories'],
              past1: ['atualizou uma memória', 'updated a memory'], pastN: ['atualizou # memórias', 'updated # memories'] },
  delegate: { doing: ['Delegando', 'Delegating'], done: ['Delegou', 'Delegated'],
              gerund1: ['delegando uma tarefa', 'delegating a task'], gerundN: ['delegando # tarefas', 'delegating # tasks'],
              past1: ['delegou uma tarefa', 'delegated a task'], pastN: ['delegou # tarefas', 'delegated # tasks'] },
  plan:     { doing: ['Atualizando o plano', 'Updating the plan'], done: ['Atualizou o plano', 'Plan updated'],
              gerund1: ['atualizando o plano', 'updating the plan'], gerundN: ['atualizando o plano', 'updating the plan'],
              past1: ['atualizou o plano', 'updated the plan'], pastN: ['atualizou o plano', 'updated the plan'] },
  skill:    { doing: ['Carregando skill', 'Loading skill'], done: ['Carregou skill', 'Skill loaded'],
              gerund1: ['carregando uma skill', 'loading a skill'], gerundN: ['carregando # skills', 'loading # skills'],
              past1: ['carregou uma skill', 'loaded a skill'], pastN: ['carregou # skills', 'loaded # skills'] },
  mcp:      { doing: ['Usando', 'Using'], done: ['Usou', 'Used'],
              gerund1: ['usando uma ferramenta MCP', 'using an MCP tool'], gerundN: ['usando # ferramentas MCP', 'using # MCP tools'],
              past1: ['usou uma ferramenta MCP', 'used an MCP tool'], pastN: ['usou # ferramentas MCP', 'used # MCP tools'] },
  other:    { doing: ['Usando', 'Using'], done: ['Usou', 'Used'],
              gerund1: ['usando uma ferramenta', 'using a tool'], gerundN: ['usando # ferramentas', 'using # tools'],
              past1: ['usou uma ferramenta', 'used a tool'], pastN: ['usou # ferramentas', 'used # tools'] },
}

const L = (pair: [string, string], pt: boolean) => (pt ? pair[0] : pair[1])

/** The built-in browser's tools (`agentistics_browser_<action>`) → [doing pt, doing en, done pt, done en]. */
const BROWSER_VERBS: Record<string, [string, string, string, string]> = {
  navigate: ['Abrindo', 'Opening', 'Abriu', 'Opened'], snapshot: ['Lendo a página', 'Reading the page', 'Leu a página', 'Read the page'],
  click: ['Clicando em', 'Clicking', 'Clicou em', 'Clicked'], type: ['Digitando em', 'Typing in', 'Digitou em', 'Typed in'],
  evaluate: ['Script da página', 'Page script', 'Script da página', 'Page script'], screenshot: ['Capturando a tela', 'Capturing the screen', 'Capturou a tela', 'Captured the screen'],
  press: ['Pressionando', 'Pressing', 'Pressionou', 'Pressed'], scroll: ['Rolando a página', 'Scrolling', 'Rolou a página', 'Scrolled'],
  select: ['Selecionando', 'Selecting', 'Selecionou', 'Selected'], wait_for: ['Esperando', 'Waiting for', 'Esperou', 'Waited for'],
}
/** The browser action a tool name carries (`navigate`, `click`…), else undefined. */
export function browserAction(name: string): string | undefined {
  const m = /browser_([a-z_]+)$/i.exec(name)
  return m && BROWSER_VERBS[m[1]!.toLowerCase()] ? m[1]!.toLowerCase() : undefined
}

/**
 * MCP tools whose action a person can name — by the tool's own name WITHOUT the server prefix → [doing pt, doing en, done pt, done en].
 * Any MCP tool not listed keeps the generic "Used" verb: a guessed verb is worse than a plain one.
 */
const MCP_VERBS: Record<string, [string, string, string, string]> = {
  agentistics_task_comment: ['Comentando na tarefa', 'Commenting on task', 'Comentou na tarefa', 'Commented on task'],
  agentistics_task_status: ['Mudando o status da tarefa', 'Changing the task status', 'Mudou o status da tarefa', 'Changed the task status'],
  agentistics_task_create: ['Criando uma tarefa', 'Creating a task', 'Criou uma tarefa', 'Created a task'],
  agentistics_task_subtask: ['Mexendo numa subtarefa', 'Working on a subtask', 'Mexeu numa subtarefa', 'Worked on a subtask'],
  agentistics_session_message: ['Escrevendo a uma sessão', 'Messaging a session', 'Escreveu a uma sessão', 'Messaged a session'],
}
/** The bare tool name of an MCP call (`agentistics_task_comment` from `mcp__agentistics__agentistics_task_comment`), lowercase. */
function mcpToolOf(name: string): string {
  const m = MCP.exec(name)
  return (m?.[2] ?? m?.[4] ?? '').toLowerCase()
}
/** True for an MCP step (not the browser) whose tool has a specific verb — its row reads "Comentou na tarefa › agentistics · task_comment". */
export function hasMcpVerb(step: ActivityStep): boolean {
  return step.kind === 'mcp' && !isBrowserStep(step) && mcpToolOf(step.name) in MCP_VERBS
}

/** The grey verb of one step row. */
export function stepVerb(step: ActivityStep, pt: boolean): string {
  const w = ACTIVITY_WORDS[step.kind]
  if (step.status === 'error') return pt ? 'Falhou' : 'Failed'
  if (step.status === 'unfinished') return pt ? 'Sem resultado' : 'No result'
  const act = step.kind === 'mcp' ? browserAction(step.name) : undefined
  if (act) { const v = BROWSER_VERBS[act]!; return step.status === 'running' ? (pt ? v[0] : v[1]) : (pt ? v[2] : v[3]) }
  if (hasMcpVerb(step)) { const v = MCP_VERBS[mcpToolOf(step.name)]!; return step.status === 'running' ? (pt ? v[0] : v[1]) : (pt ? v[2] : v[3]) }
  return L(step.status === 'running' ? w.doing : w.done, pt)
}

/**
 * OPENCODE.SESSAO — what the folded text under a step IS, named for it: an edit carries its diff, a todo list its checklist,
 * a subagent its answer, a read the file's contents. "output" under all of them made a diff read as something a command printed.
 */
export function outputLabel(kind: ActivityKind, pt: boolean, output?: string): string {
  // A command whose output carries a parseable pass count says it ("2 passaram"); anything else keeps the plain word.
  if (kind === 'run' && output) {
    const m = /(?:^|\s)(\d+)\s+(?:pass(?:ed|ing)?|passaram)\b/im.exec(output)
    if (m) return pt ? (m[1] === '1' ? '1 passou' : `${m[1]} passaram`) : `${m[1]} passed`
  }
  switch (kind) {
    case 'edit': case 'write': case 'memory': return pt ? 'alterações' : 'changes'
    case 'plan': return pt ? 'lista' : 'list'
    case 'delegate': return pt ? 'resposta' : 'answer'
    case 'read': return pt ? 'conteúdo' : 'contents'
    default: return pt ? 'saída' : 'output'
  }
}

export type OutputMark = 'add' | 'del' | 'hunk' | null
/**
 * PURE. A change's lines, each marked `add` (`+`), `del` (`-`) or `hunk` (`@@`), so the diff can be read as one — only for a
 * step that CHANGED something (edit / write / memory): a command that prints `-rw-r--r--` is not a deletion. null otherwise.
 */
export function outputLines(kind: ActivityKind, output: string): Array<{ text: string; mark: OutputMark }> | null {
  if (kind !== 'edit' && kind !== 'write' && kind !== 'memory') return null
  const lines = output.split('\n')
  if (!lines.some(l => /^[+-]/.test(l))) return null
  return lines.map(text => ({ text, mark: text.startsWith('@@') ? 'hunk' : text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : null }))
}

/**
 * PURE. The "+12 −3" an edit line carries: how many lines the change added and removed, counted from the step's own
 * diff output (file headers `+++`/`---` excluded). null when the step is not a change, carries no diff, or the diff has
 * no added/removed line — no count is never drawn as "+0 −0".
 */
export function diffCounts(step: Pick<ActivityStep, 'kind' | 'output'>): { added: number; removed: number } | null {
  if (step.kind !== 'edit' || !step.output) return null
  const lines = outputLines(step.kind, step.output)
  if (!lines) return null
  let added = 0
  let removed = 0
  for (const l of lines) {
    if (l.mark === 'add' && !l.text.startsWith('+++')) added++
    else if (l.mark === 'del' && !l.text.startsWith('---')) removed++
  }
  return added + removed > 0 ? { added, removed } : null
}

/** At most this many phrases before "and N more" — the line must stay ONE line. */
export const MAX_PHRASES = 3

/**
 * Which kinds a summary names FIRST: what CHANGED something outranks what only looked. With eleven
 * steps there is room for three phrases, and "read 2 files, ran a search" in the first slots hides
 * the file that was created — the thing the person will ask about.
 */
export const IMPACT: readonly ActivityKind[] = ['write', 'memory', 'edit', 'delegate', 'run', 'web', 'search', 'read', 'plan', 'skill', 'mcp', 'other']

/**
 * The summary line: "Criando um arquivo, atualizando 3 memórias e executando 6 comandos".
 * Phrases by IMPACT (ties keep first appearance), the first letter up. Running
 * reads in the gerund (the owner's own wording); a finished run reads in the past.
 */
export function summarize(steps: readonly ActivityStep[], running: boolean, pt: boolean): string {
  // The built-in browser is named as ONE thing ("usou o navegador (4 ações)") — it is a place, not a tool count.
  type Key = ActivityKind | 'browser'
  const order: Key[] = []
  const count = new Map<Key, number>()
  let unfinished = 0
  for (const s of steps) {
    if (s.status === 'unfinished') { unfinished++; continue }
    const k: Key = isBrowserStep(s) ? 'browser' : s.kind
    if (!count.has(k)) order.push(k)
    count.set(k, (count.get(k) ?? 0) + 1)
  }
  const phrase = (k: Key) => {
    const n = count.get(k)!
    if (k === 'browser') {
      return running ? (pt ? `usando o navegador (${n} ${n === 1 ? 'ação' : 'ações'})` : `using the browser (${n} ${n === 1 ? 'action' : 'actions'})`)
        : (pt ? `usou o navegador (${n} ${n === 1 ? 'ação' : 'ações'})` : `used the browser (${n} ${n === 1 ? 'action' : 'actions'})`)
    }
    const w = ACTIVITY_WORDS[k]
    const pair = running ? (n === 1 ? w.gerund1 : w.gerundN) : (n === 1 ? w.past1 : w.pastN)
    return L(pair, pt).replace('#', String(n))
  }
  const rank = (k: Key) => (k === 'browser' ? IMPACT.indexOf('web') + 0.5 : IMPACT.indexOf(k))
  order.sort((a, b) => rank(a) - rank(b))
  // A generic tool alongside named activity adds a count, not another "used a tool" clause.
  const other = order.length > 1 ? (count.get('other') ?? 0) : 0
  if (other) order.splice(order.indexOf('other'), 1)
  // The browser is a PLACE the person watches: it is always named, even when the IMPACT order would fold it into "N more"
  // (it then makes a fourth phrase rather than disappearing). Everything else keeps the cut at MAX_PHRASES.
  const named = new Set<Key>(order.slice(0, MAX_PHRASES))
  if (count.has('browser')) named.add('browser')
  const shown = order.filter(k => named.has(k)).map(phrase)
  const rest = order.filter(k => !named.has(k)).reduce((a, k) => a + count.get(k)!, 0)
  if (rest > 0) shown.push(pt ? `mais ${rest} ${rest === 1 ? 'ação' : 'ações'}` : `${rest} more ${rest === 1 ? 'action' : 'actions'}`)
  if (other > 0) shown.push(pt ? `mais ${other} ${other === 1 ? 'ferramenta' : 'ferramentas'}` : `${other} other ${other === 1 ? 'tool' : 'tools'}`)
  const joined = shown.length <= 1 ? (shown[0] ?? '')
    : `${shown.slice(0, -1).join(', ')} ${pt ? 'e' : 'and'} ${shown[shown.length - 1]}`
  const noResult = unfinished > 0
    ? (pt ? `${unfinished} ${unfinished === 1 ? 'passo' : 'passos'} sem resultado` : `${unfinished} ${unfinished === 1 ? 'step' : 'steps'} without a result`)
    : ''
  const summary = [joined, noResult].filter(Boolean).join(' · ')
  return summary ? summary[0]!.toUpperCase() + summary.slice(1) : ''
}

/** "1 min 20 s", "45 s", "2 h 03 min" — the same shape in both languages. `null` when unknown. */
export function fmtSpan(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}

/**
 * The run's duration: start → end (or → `now` while running). `null` when the transcript has no times, and when the
 * span is under a second (one call in one turn has no measurable span — never print `0 s`). `endedAt` is the last
 * tool turn, or the assistant sentence that followed it — NEVER the person's next message, which is idle waiting.
 * The threshold here (1 s, a WHOLE run printed in seconds) is deliberately coarser than `MIN_STEP_MS` (100 ms, one step
 * printed in ms): the headline says "46 s", a step bar can honestly say "400 ms".
 */
export function groupSpanMs(g: ActivityGroup, now: number): number | null {
  if (!g.startedAt) return null
  const a = Date.parse(g.startedAt)
  const b = g.running ? now : g.endedAt ? Date.parse(g.endedAt) : NaN
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  const ms = Math.max(0, b - a)
  return ms < 1000 ? null : ms
}

// ── steps ───────────────────────────────────────────────────────────────────────────────────────

/** A turn's calls as steps. The LAST call of a `pending` turn is the one running now. */
export function stepsOfTurn(turn: TurnLike): ActivityStep[] {
  const calls = turn.tools ?? []
  return calls.map((c, i) => {
    const kind = kindOf(c)
    const running = turn.pending === true && i === calls.length - 1
    const object = objectOf(c, kind)
    const d = c.detail?.trim() ?? ''
    const byName = !d || kind === 'other' || (kind === 'mcp' && !browserAction(c.name))
    return {
      kind, name: c.name, object, ...(byName ? { byName: true as const } : {}),
      ...(c.detail ? { detail: c.detail } : {}), ...(c.ref ? { ref: c.ref } : {}),
      ...(c.output ? { output: c.output } : {}),
      ...(turn.at ? { at: turn.at } : {}),
      status: c.failed ? 'error' : running ? 'running' : 'done',
    }
  })
}

// ── runs: the opened detail (CHAT.LINHA-DE-ACOES, owner 2026-12-23: "A outside, the C detail inside") ──

/** A step with how long it took, `null` when the transcript's clock cannot say. */
export interface TimedStep { step: ActivityStep; ms: number | null }

/** CONSECUTIVE steps of one kind, in chronological order. A kind that comes back later is a NEW run. */
export interface ActivityRun {
  kind: ActivityKind
  /** An MCP run made of the built-in browser's tools — its own run, never merged with another MCP server's. */
  browser: boolean
  /** The MCP server when the run is MCP and every step names the same one. */
  server?: string
  steps: TimedStep[]
  /** Sum of the known step durations; `null` when no step has one. */
  ms: number | null
}

/**
 * PURE. The group's steps as runs of one kind each. A step's duration is the gap to the NEXT step's turn (the last
 * one ends where the group does — `endedAt`, or `now` while running); a gap under `MIN_STEP_MS` or with no clock is
 * `null`, never `0`. Calls that share ONE timestamp (several tools in one turn) have no clock of their own: the
 * transcript cannot say how the turn's time splits between them, so NONE of them gets a time — never a fake split.
 */
export const MIN_STEP_MS = 100

export function runsOf(g: ActivityGroup, now: number): ActivityRun[] {
  const end = g.running ? now : g.endedAt ? Date.parse(g.endedAt) : NaN
  const sharedAt = new Map<string, number>()
  for (const s of g.steps) if (s.at) sharedAt.set(s.at, (sharedAt.get(s.at) ?? 0) + 1)
  const timed: TimedStep[] = g.steps.map((step, i) => {
    const a = step.at ? Date.parse(step.at) : NaN
    const nextAt = g.steps[i + 1]?.at
    const b = i + 1 < g.steps.length ? (nextAt ? Date.parse(nextAt) : NaN) : end
    const alone = !step.at || sharedAt.get(step.at) === 1
    const ms = alone && Number.isFinite(a) && Number.isFinite(b) && b - a >= MIN_STEP_MS ? b - a : null
    return { step, ms }
  })
  const runs: ActivityRun[] = []
  for (const t of timed) {
    const last = runs[runs.length - 1]
    const browser = isBrowserStep(t.step)
    if (last && last.kind === t.step.kind && last.browser === browser) last.steps.push(t)
    else runs.push({ kind: t.step.kind, browser, steps: [t], ms: null })
  }
  for (const r of runs) {
    const known = r.steps.filter(t => t.ms !== null)
    r.ms = known.length ? known.reduce((a, t) => a + t.ms!, 0) : null
    if (r.kind === 'mcp') {
      const servers = new Set(r.steps.map(t => mcpServerOf(t.step.name).toLowerCase()))
      if (servers.size === 1 && [...servers][0]) r.server = [...servers][0]!
    }
  }
  return runs
}

/** One segment of the strip under the summary: a step, in order, `weight` = its share of the width. */
export interface StripSegment { kind: ActivityKind; browser: boolean; status: StepStatus; weight: number }

/**
 * PURE. The strip under the closed summary: ONE segment per step, coloured by kind (the surface reads `kind`/`browser`),
 * as wide as the step lasted. A step with no time (no clock, a shared turn, under `MIN_STEP_MS`) still gets a segment of
 * a minimum width — it happened, and a missing segment would read as a step that did not — never a width of its own invention
 * beyond that floor (5 % of the longest known step, at least 1).
 */
export function stripOf(g: ActivityGroup, now: number): StripSegment[] {
  const timed = runsOf(g, now).flatMap(r => r.steps)
  const longest = Math.max(0, ...timed.map(t => t.ms ?? 0))
  const floor = longest > 0 ? longest * 0.05 : 1
  return timed.map(t => ({
    kind: t.step.kind, browser: isBrowserStep(t.step), status: t.step.status,
    weight: t.ms !== null ? Math.max(t.ms, floor) : floor,
  }))
}

/** The label of a run's header: the kind's own word (NAVEGADOR is a `web` run of browser tools; see `runLabel`). */
const RUN_LABEL: Record<ActivityKind, [string, string]> = {
  read: ['Leitura', 'Reading'], edit: ['Edição', 'Editing'], write: ['Criação', 'Creating'], run: ['Comando', 'Command'],
  search: ['Busca', 'Search'], web: ['Web', 'Web'], memory: ['Memória', 'Memory'], delegate: ['Worker', 'Worker'],
  plan: ['Plano', 'Plan'], skill: ['Skill', 'Skill'], mcp: ['MCP', 'MCP'], other: ['Outros', 'Other'],
}

/** True for a run made only of the built-in browser's MCP tools. */
export function isBrowserRun(run: ActivityRun): boolean {
  return run.browser
}

/** A step made by the built-in browser (`agentistics_browser_*`). */
export function isBrowserStep(step: ActivityStep): boolean {
  // Only an action the browser VOCABULARY knows: an unknown `…browser_frobnicate` would otherwise head a NAVEGADOR run with a raw verb.
  return step.kind === 'mcp' && browserAction(step.name) !== undefined
}

/** A run's header text, upper-cased by the surface. A browser run (the `agentistics_browser_*` tools) says NAVEGADOR. */
export function runLabel(run: ActivityRun, pt: boolean): string {
  if (isBrowserRun(run)) return pt ? 'Navegador' : 'Browser'
  const base = L(RUN_LABEL[run.kind], pt)
  return run.kind === 'mcp' && run.server ? `${base} ${run.server}` : base
}

/** "N ações · 2,4 s" — the right side of a run's header. */
export function runCounts(run: ActivityRun, pt: boolean): string {
  const n = run.steps.length
  const span = fmtMs(run.ms, pt)
  return `${n} ${pt ? (n === 1 ? 'ação' : 'ações') : (n === 1 ? 'action' : 'actions')}${span ? ` · ${span}` : ''}`
}

/** "400 ms", "1,2 s" (dot in English), "41,0 s", "1 min 20 s"; `null` when unknown. */
export function fmtMs(ms: number | null, pt = false): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}`.replace('.', pt ? ',' : '.') + ' s'
  return fmtSpan(ms)
}

// ── groupings (the options) ─────────────────────────────────────────────────────────────────────

export type ChatItem<T extends TurnLike> =
  | { type: 'turn'; turn: T; index: number }
  | { type: 'activity'; group: ActivityGroup }

/**
 * OPTION B — consecutive tool calls between two things SAID become one group. A turn that carries
 * text closes the run before its text; its own calls (made after it spoke) open the next run.
 */
export function groupConsecutive<T extends TurnLike>(turns: readonly T[]): ChatItem<T>[] {
  const out: ChatItem<T>[] = []
  let cur: ActivityGroup | null = null
  const close = (endedAt?: string) => {
    if (!cur) return
    if (endedAt && !cur.running) cur.endedAt = endedAt
    out.push({ type: 'activity', group: cur })
    cur = null
  }
  turns.forEach((t, index) => {
    const said = t.text.trim() !== ''
    if (said || t.role === 'user') {
      // A PERSON's message closes the run but is not part of it: the wait for them is idle, not execution.
      close(t.role === 'assistant' ? t.at : undefined)
      out.push({ type: 'turn', turn: t, index })
    }
    if (t.role === 'assistant' && (t.tools?.length ?? 0) > 0) {
      cur ??= { key: `g${t.tools?.[0]?.ref ?? t.at ?? `i${index}`}`, steps: [], ...(t.at ? { startedAt: t.at } : {}), running: false }
      cur.steps.push(...stepsOfTurn(t))
      cur.running = t.pending === true
      if (t.at) cur.endedAt = t.at
    }
  })
  close()
  return out
}

/**
 * OPTION A — everything one PERSON's turn caused becomes ONE group, placed right under that person's
 * message; the assistant's sentences follow it untouched.
 */
export function groupPerExchange<T extends TurnLike>(turns: readonly T[]): ChatItem<T>[] {
  const out: ChatItem<T>[] = []
  let cur: ActivityGroup | null = null
  let slot = -1
  let said: ChatItem<T>[] = []
  const flush = (endedAt?: string) => {
    if (cur) {
      if (endedAt && !cur.running) cur.endedAt = endedAt
      out.push({ type: 'activity', group: cur })
    }
    out.push(...said)
    cur = null; said = []
  }
  let lastAt: string | undefined
  turns.forEach((t, index) => {
    if (t.role === 'user') { flush(lastAt); out.push({ type: 'turn', turn: t, index }); slot = index; lastAt = undefined; return }
    // The exchange lasts until the assistant's LAST turn in it — its closing sentence included.
    if (t.at) lastAt = t.at
    if (t.text.trim() !== '') said.push({ type: 'turn', turn: t, index })
    if ((t.tools?.length ?? 0) > 0) {
      cur ??= { key: `x${turns[slot]?.at ?? slot}`, steps: [], ...(t.at ? { startedAt: t.at } : {}), running: false }
      cur.steps.push(...stepsOfTurn(t))
      cur.running = t.pending === true
    }
  })
  flush(lastAt)
  return out
}

/**
 * `ChatTurn` carries no per-turn `pending`, so "is the trailing run still going" comes from the
 * SESSION: when it is working and the conversation ends on a run, that run is live and its last
 * step is the one in flight. Returns new items; the input is untouched.
 */
export function markTrailingRunning<T extends TurnLike>(items: readonly ChatItem<T>[], working: boolean): ChatItem<T>[] {
  const last = items[items.length - 1]
  if (!last || last.type !== 'activity') return [...items]
  // Not working = nothing is live: a pending step is shown unfinished, with no spinner or clock.
  if (!working) {
    const steps = last.group.steps.map(s => (s.status === 'running' ? { ...s, status: 'unfinished' as const } : s))
    return [...items.slice(0, -1), { type: 'activity', group: { ...last.group, steps, running: false } }]
  }
  const steps = last.group.steps.map((s, i, all) => (i === all.length - 1 && s.status !== 'error' ? { ...s, status: 'running' as const } : s))
  const { endedAt: _drop, ...rest } = last.group
  return [...items.slice(0, -1), { type: 'activity', group: { ...rest, steps, running: true } }]
}

/**
 * With the activity line OFF (the default), a turn that only used tools is not a message and draws nothing — fine
 * while a sentence follows it, but an exchange that ends WITHOUT one (a model that ran a tool and stopped) left the
 * person's message unanswered on screen, as if nothing had happened. Every such SILENT exchange gets one activity
 * group, keyed by the index of its last tool turn (where it is drawn). Exchanges with any text are untouched, and
 * so is the LAST exchange while the session is still `working` — its sentence may be on its way.
 */
export function silentToolRuns<T extends TurnLike>(turns: readonly T[], working = false): Map<number, ActivityGroup> {
  const out = new Map<number, ActivityGroup>()
  let run: { group: ActivityGroup; at: number } | null = null
  let said = false
  const close = () => { if (run && !said) out.set(run.at, run.group); run = null; said = false }
  turns.forEach((t, index) => {
    if (t.role === 'user') { close(); return }
    if (t.text.trim() !== '') said = true
    if ((t.tools?.length ?? 0) > 0) {
      run ??= { group: { key: `s${t.tools?.[0]?.ref ?? t.at ?? `i${index}`}`, steps: [], ...(t.at ? { startedAt: t.at } : {}), running: false }, at: index }
      run.group.steps.push(...stepsOfTurn(t))
      run.at = index
      if (t.at) run.group.endedAt = t.at
    }
  })
  if (!working) close()
  return out
}
