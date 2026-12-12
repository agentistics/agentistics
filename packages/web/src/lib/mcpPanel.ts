/**
 * mcpPanel.ts — PURE: the words and the rules of the aside's MCP tab.
 *
 * Two things are decided here rather than in the JSX, because both are honesty rules.
 *
 * **THE STATUS IS NEVER "OFFLINE".** The server reports what it could actually establish
 * (`mcp-status.ts`): a process is running this command, nothing is running it, it runs somewhere
 * else, its config names no command, or we could not look — with the reason. A stdio MCP server
 * exists only while a session that uses it runs, so "nothing is running it" is the NORMAL state and
 * calling it offline would be a fault reported where there is none.
 *
 * **A SCOPE IS A DECISION ABOUT REACH, so it is said in a sentence, not shown as a code.** `user`
 * configures every project on this machine; `project` is written into a repository other people
 * pull; `local` is this directory on this machine only. A picker that offered three words and no
 * consequences would be a picker people choose from at random.
 */

import { HARNESS_LABELS, hasVaultHeader, vaultHeaderRefusalText } from '@agentistics/core'

export type McpScope = 'user' | 'local' | 'project'
export type McpTransport = 'stdio' | 'http' | 'sse' | 'ws'
/** The assistants whose servers this tab can manage; anything else is Claude's panel. */
export type McpAssistant = 'claude' | 'opencode' | 'hermes'

export const mcpAssistant = (harness: string | undefined): McpAssistant =>
  harness === 'opencode' || harness === 'hermes' ? harness : 'claude'

const ASSISTANT_LABEL = HARNESS_LABELS

export type McpRunState =
  | { state: 'running'; pids: number[] }
  | { state: 'idle' }
  | { state: 'remote' }
  | { state: 'unrunnable' }
  | { state: 'unknown'; reason: string }

export interface McpEntry {
  name: string
  scope: McpScope
  transport: McpTransport
  command?: string
  args?: string[]
  envKeys?: string[]
  url?: string
  projectPath?: string
  /** The `agentistics` server: handed to every session by agentistics, so no edit and no removal. */
  builtin?: boolean
  /** `false` = configured but not started by the assistant. */
  enabled?: boolean
  /**
   * The server's own configuration as JSON, with every env VALUE stripped and the keys kept.
   *
   * The panel shows it so a person can read and edit what is actually configured. The values never
   * cross the boundary — one server configured here holds a database URI with credentials in it.
   */
  config: string
  run: McpRunState
}

export interface McpListPayload {
  servers: McpEntry[]
  projectPath?: string
  canWrite: boolean
  harness?: 'opencode' | 'hermes'
}

/** The status, as a word and a colour. Never a colour alone, and never the word "offline". */
export function runText(run: McpRunState, pt: boolean): { text: string; color: string; detail?: string } {
  switch (run.state) {
    case 'running':
      return {
        text: pt ? 'rodando' : 'running',
        color: '#22c55e',
        detail: pt
          ? `${run.pids.length} processo${run.pids.length === 1 ? '' : 's'} nesta máquina`
          : `${run.pids.length} process${run.pids.length === 1 ? '' : 'es'} on this machine`,
      }
    case 'idle':
      return {
        text: pt ? 'configurado' : 'configured',
        color: 'var(--text-tertiary)',
        // NOT "offline": a stdio server runs only while a session that uses it runs.
        detail: pt
          ? 'nenhum processo agora — um servidor stdio só roda enquanto uma sessão que o usa está aberta'
          : 'no process right now — a stdio server only runs while a session using it is open',
      }
    case 'remote':
      return {
        text: pt ? 'remoto' : 'remote',
        color: '#60a5fa',
        detail: pt
          ? 'roda em outro lugar; esta máquina não tem como ver se está no ar'
          : 'runs elsewhere; this machine cannot see whether it is up',
      }
    case 'unrunnable':
      return {
        text: pt ? 'sem comando' : 'no command',
        color: '#f59e0b',
        detail: pt
          ? 'a configuração não diz o que executar, então nada consegue rodá-lo'
          : 'the config does not say what to run, so nothing can run it',
      }
    case 'unknown':
      return {
        text: pt ? 'não dá para saber' : 'cannot tell',
        color: 'var(--text-tertiary)',
        detail: unknownReason(run.reason, pt),
      }
  }
}

/** The `LiveUnavailableReason` codes, in words — the same sentences the live-sessions panel uses. */
function unknownReason(reason: string, pt: boolean): string {
  switch (reason) {
    case 'unsupported-platform': return pt ? 'esta máquina não é Linux nem macOS, e nenhuma outra fonte de processos existe aqui' : 'this machine is neither Linux nor macOS, and no other process source exists here'
    case 'no-proc': return pt ? '/proc não está acessível' : '/proc is not readable'
    case 'no-ps': return pt ? 'não foi possível executar ps/lsof nesta máquina' : 'ps/lsof could not be run on this machine'
    case 'container-isolated': return pt ? 'este container não enxerga os processos do host' : 'this container cannot see the host’s processes'
    case 'permission-denied': return pt ? 'os processos do host não podem ser lidos por este usuário' : 'the host’s processes cannot be read by this user'
    case 'capability-off': return pt ? 'este perfil de exposição não permite ler processos' : 'this exposure profile does not allow reading processes'
    default: return reason
  }
}

/** What a scope MEANS — the sentence that goes beside the choice, not a code. */
export function scopeText(scope: McpScope, pt: boolean, assistant: McpAssistant = 'claude'): { label: string; reach: string } {
  switch (scope) {
    case 'user':
      return {
        label: pt ? 'Esta máquina' : 'This machine',
        reach: pt ? 'todos os projetos que você abrir aqui' : 'every project you open here',
      }
    case 'local':
      return {
        label: pt ? 'Só este diretório' : 'This directory only',
        reach: pt ? 'este diretório, nesta máquina, e mais nada' : 'this directory, on this machine, and nothing else',
      }
    case 'project':
      return {
        label: pt ? 'Este repositório' : 'This repository',
        // It is a file other people pull — that is the consequence worth stating.
        reach: assistant === 'opencode'
          ? (pt ? 'gravado no opencode.json do repositório — vale para quem usar esse arquivo' : 'written into the repository’s opencode.json — it applies to everyone using that file')
          : pt
          ? 'gravado em .mcp.json e versionado — vale para quem clonar o repositório'
          : 'written into .mcp.json and committed — it applies to everyone who clones the repository',
      }
  }
}

/**
 * Which scopes may be offered here.
 *
 * `local` and `project` are resolved against a directory, so with no directory they are ABSENT
 * rather than present-and-failing — the same rule the cockpit applies to a rebuild that cannot work
 * here. Silently turning either into `user` would configure every project on the machine from a
 * button that said "this repository".
 */
export function offerableScopes(projectPath: string | undefined, assistant: McpAssistant = 'claude'): McpScope[] {
  if (assistant === 'hermes') return ['user']
  if (assistant === 'opencode') return projectPath ? ['user', 'project'] : ['user']
  return projectPath ? ['user', 'local', 'project'] : ['user']
}

/** What a removal actually runs, named — never `claude mcp` for a server that is not Claude's. */
export function removalText(assistant: McpAssistant, pt: boolean): string {
  if (assistant === 'claude') return pt ? 'Isso roda `claude mcp remove` e altera a configuração de verdade.' : 'This runs `claude mcp remove` and changes the real configuration.'
  if (assistant === 'hermes') return pt ? 'Isso roda `hermes mcp remove` e altera a configuração de verdade.' : 'This runs `hermes mcp remove` and changes the real configuration.'
  return pt ? 'Isso apaga a entrada do opencode.json (só a seção `mcp`) e altera a configuração de verdade.' : 'This deletes the entry from opencode.json (only the `mcp` section) and changes the real configuration.'
}

/** Why saving an edit is not an in-place edit. */
export function replaceText(assistant: McpAssistant, pt: boolean): string {
  const how = assistant === 'claude'
    ? (pt ? 'porque é assim que o `claude mcp` altera um servidor' : 'because that is how `claude mcp` changes a server')
    : (pt ? `porque é assim que o ${ASSISTANT_LABEL[assistant]} é alterado aqui` : `because that is how ${ASSISTANT_LABEL[assistant]} is changed here`)
  return pt
    ? `Salvar remove e adiciona de novo, ${how}. Se a segunda etapa falhar, a versão atual é restaurada.`
    : `Saving removes and re-adds, ${how}. If the second step fails, the current version is restored.`
}

/** The note on the one row nobody removes. */
export function builtinText(pt: boolean): string {
  return pt
    ? 'Entregue pelo agentistics a cada sessão — não dá para editar nem remover.'
    : 'Handed to every session by agentistics — it cannot be edited or removed.'
}

/** The sentence for the one thing a machine without the harness's CLI cannot do. */
export function cannotWriteText(pt: boolean, assistant: McpAssistant = 'claude'): string {
  if (assistant !== 'claude') {
    const name = ASSISTANT_LABEL[assistant]
    return pt
      ? `O ${name} não está instalado nesta máquina — aqui dá para ver, não para mudar.`
      : `${name} is not installed on this machine — this panel can show it, not change it.`
  }
  return pt
    ? 'O comando `claude` não está nesta máquina, e é ele que grava a configuração de MCP — aqui dá para ver, não para mudar.'
    : 'The `claude` command is not on this machine, and it is what writes the MCP configuration — this panel can show it, not change it.'
}

/**
 * The refusal the server would give, said while the person is still typing. `null` for JSON that
 * does not read yet, and for anything but a `vault://` inside a remote server's `headers` object.
 */
export function vaultHeaderRefusal(assistant: McpAssistant, paste: string, pt: boolean): string | null {
  let doc: unknown
  try { doc = JSON.parse(paste) } catch { return null }
  const found = (v: unknown): boolean => typeof v === 'object' && v !== null
    && ((typeof (v as Record<string, unknown>).url === 'string' && hasVaultHeader((v as Record<string, unknown>).headers))
      || Object.values(v).some(found))
  return found(doc) ? vaultHeaderRefusalText(pt ? 'pt' : 'en') : null
}

/** How many are running right now. The reason to look, and the dot on the tab. */
export function runningMcpCount(servers: readonly McpEntry[] | null): number {
  return servers ? servers.filter(s => s.run.state === 'running').length : 0
}
