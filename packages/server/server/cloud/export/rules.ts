/**
 * cloud/export/rules.ts — PURE: what may leave this computer when a session is sent to the Cloud, and what is said about it.
 *
 * `gather.ts` reads the disk and git, `service.ts` talks to the Cloud; the decisions of both are here. Nothing in a refusal
 * ever carries the secret that was found: only the name of the file.
 */
import { defaultSecretClass, isEnvPath, looksLikeSecret, SCAN_HEAD_BYTES } from '../../../../vault/src/checkpoint/exclude'
import { normalizeGitRemote } from '@agentistics/core'

export type ExportCode =
  | 'not_connected' | 'access_lost' | 'cooling' | 'busy' | 'unavailable' | 'refused' | 'unreachable' | 'canceled'
  | 'no_session' | 'not_hosted' | 'working' | 'other_assistant' | 'no_conversation' | 'linked_conversation'
  | 'no_repo' | 'not_github' | 'no_base' | 'repo_conflict' | 'repo_failed' | 'too_large' | 'secret' | 'keeps_changing'

export class ExportError extends Error {
  override readonly name = 'ExportError'
  /** `files`: names only. `retryAfter`: seconds. */
  constructor(readonly code: ExportCode, readonly files: readonly string[] = [], readonly retryAfter?: number) { super(code) }
}

const TEXT: Record<ExportCode, { pt: string; en: string }> = {
  not_connected: { pt: 'Este computador não está conectado à sua conta.', en: 'This computer is not connected to your account.' },
  access_lost: { pt: 'A sua conta não aceita mais este computador para isto. Nada mais foi enviado.', en: 'Your account no longer accepts this computer for this. Nothing else was sent.' },
  cooling: { pt: 'Muitos pedidos seguidos. Tente de novo em alguns minutos.', en: 'Too many requests in a row. Try again in a few minutes.' },
  busy: { pt: 'Há envios demais em andamento. Espere um terminar.', en: 'Too many sessions are being sent. Wait for one to finish.' },
  unavailable: { pt: 'A Nuvem não aceitou o pedido agora. A sessão continua aqui. Tente de novo.', en: 'The Cloud did not accept the request now. The session stays here. Try again.' },
  refused: { pt: 'A Nuvem não aceitou esta sessão. Ela continua aqui.', en: 'The Cloud did not accept this session. It stays here.' },
  unreachable: { pt: 'O envio não terminou. A sessão continua aqui. Verifique a internet e tente de novo.', en: 'Sending did not finish. The session stays here. Check the internet connection and try again.' },
  canceled: { pt: 'O pedido foi cancelado ou venceu. A sessão continua aqui.', en: 'The request was canceled or expired. The session stays here.' },
  no_session: { pt: 'Essa sessão não está mais neste computador.', en: 'That session is no longer on this computer.' },
  not_hosted: { pt: 'Essa sessão foi aberta fora do agentistics. Continue-a por aqui antes de mandar.', en: 'That session was opened outside agentistics. Continue it here before sending it.' },
  working: { pt: 'A sessão está trabalhando ou esperando uma resposta sua. Mande quando ela terminar.', en: 'The session is working or waiting for an answer from you. Send it when it finishes.' },
  other_assistant: { pt: 'Por enquanto só sessões do Claude Code podem ir para a Nuvem.', en: 'For now only Claude Code sessions can go to the Cloud.' },
  no_conversation: { pt: 'A conversa dessa sessão ainda não foi gravada neste computador.', en: 'The conversation of that session is not saved on this computer yet.' },
  linked_conversation: { pt: 'A pasta da conversa tem um atalho para outro lugar do computador. Por segurança, ela não pode ser enviada assim.', en: 'The folder of the conversation has a link to another place on the computer. For safety, it cannot be sent like this.' },
  no_repo: { pt: 'A pasta da sessão não é um repositório git.', en: 'The folder of the session is not a git repository.' },
  not_github: { pt: 'O repositório da sessão não está no GitHub.', en: 'The repository of the session is not on GitHub.' },
  no_base: { pt: 'Nenhum commit desta pasta está no GitHub ainda. Envie o branch ao GitHub e tente de novo.', en: 'No commit of this folder is on GitHub yet. Push the branch to GitHub and try again.' },
  repo_conflict: { pt: 'Há um conflito de merge aberto nesta pasta. Resolva antes de mandar.', en: 'There is an open merge conflict in this folder. Resolve it before sending.' },
  repo_failed: { pt: 'O git não conseguiu ler as mudanças desta pasta. Nada da sessão foi enviado.', en: 'Git could not read the changes of this folder. Nothing of the session was sent.' },
  too_large: { pt: 'A sessão passa do tamanho máximo que pode ser enviado (512 MB).', en: 'The session is over the largest size that can be sent (512 MB).' },
  secret: { pt: 'Parece haver um segredo em: {files}. Tire-o dos arquivos e dos commits que ainda não estão no GitHub e tente de novo.', en: 'There seems to be a secret in: {files}. Take it out of the files and of the commits that are not on GitHub yet, and try again.' },
  keeps_changing: { pt: 'A sessão continuou mudando durante o envio. Ela continua aqui. Tente de novo quando ela parar.', en: 'The session kept changing while it was being sent. It stays here. Try again when it stops.' },
}

const NAMED_MAX = 5
export function exportSentence(code: ExportCode, lang: 'pt' | 'en', files: readonly string[] = []): string {
  const more = files.length - NAMED_MAX
  const names = files.slice(0, NAMED_MAX).join(', ') + (more > 0 ? (lang === 'pt' ? ` e mais ${more}` : ` and ${more} more`) : '')
  return TEXT[code][lang].replace('{files}', () => names)
}

// ── the session ──

export interface SourceRow {
  id: string
  harness: string
  state: string
  /** Something it started is still running, or it waits for its workers. */
  background?: boolean
  waitingOnWorkers?: number
  cwd: string
  conversationId?: string
  model?: string
}

/** The states in which the last turn is over and nothing is being asked. Anything else, a new state included, is refused. */
const SETTLED = new Set(['waiting', 'idle', 'exited', 'lost', 'closed'])
const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Why this session cannot be sent, before anything is read of it or asked of the Cloud. */
export function rowRefusal(row: SourceRow | null): ExportCode | null {
  if (!row) return 'no_session'
  // @harness-adapters-only: the Cloud's own contract (`x-agentistics-constants.import.harnesses`), not a list of surfaces.
  if (row.harness !== 'claude') return 'other_assistant'
  if (row.state === 'unknown') return 'not_hosted'
  if (!SETTLED.has(row.state) || row.background === true || (row.waitingOnWorkers ?? 0) > 0) return 'working'
  if (!row.conversationId || !CONVERSATION.test(row.conversationId)) return 'no_conversation'
  return null
}

/** The files of ONE conversation inside its folder: its own transcript and its subagents'. Never a neighbour's. */
export const conversationFiles = (conversationId: string, subagents: readonly string[]): string[] => [
  `${conversationId}.jsonl`,
  ...subagents.filter(n => /^[A-Za-z0-9_.-]{1,120}\.jsonl$/.test(n)).sort().map(n => `${conversationId}/subagents/${n}`),
]

// ── the repository ──

const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/
/** `owner/name` when the address is GitHub's, else null. */
export function githubSlug(url: string): string | null {
  const m = /^(?:www\.|ssh\.)?github\.com\/(.+)$/.exec(normalizeGitRemote(url))
  return m && SLUG.test(m[1]!) && !/\/\.{1,2}$/.test(m[1]!) ? m[1]! : null
}

// ── secrets ──

const OVERLAP = 4096
/** The scanner over ALL of `content` (the library's reads only the head), a file saved as UTF-16 included. */
export function hasSecret(content: Uint8Array): boolean {
  const b = Buffer.from(content.buffer, content.byteOffset, content.byteLength)
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
    const even = Buffer.from(b.subarray(2, b.length - (b.length % 2)))
    return hasSecret(new Uint8Array(Buffer.from((b[0] === 0xff ? even : even.swap16()).toString('utf16le'), 'utf8')))
  }
  for (let at = 0; at === 0 || at + OVERLAP < b.length; at += SCAN_HEAD_BYTES - OVERLAP) {
    if (looksLikeSecret(b.subarray(at, at + SCAN_HEAD_BYTES))) return true
  }
  return false
}

const TEMPLATE = /\.(example|sample|template|dist)$/i
/** A name that is a secret by convention, in a file git follows. A template of one is judged by its content alone. */
export const secretName = (path: string): boolean => !TEMPLATE.test(path) && (isEnvPath(path) || defaultSecretClass(path))

/**
 * The files whose lines in a patch carry a secret. Removed lines are left alone: they are of a commit, and the commits that
 * are not on GitHub are scanned whole.
 */
export function secretsInPatch(patch: Uint8Array): string[] {
  const b = Buffer.from(patch.buffer, patch.byteOffset, patch.byteLength)
  const found: string[] = []
  const mark = Buffer.from('diff --git ')
  let at = b.indexOf(mark)
  while (at >= 0) {
    let next = b.indexOf(mark, at + 1)
    while (next > 0 && b[next - 1] !== 10) next = b.indexOf(mark, next + 1)
    const part = b.subarray(at, next < 0 ? b.length : next)
    const lines = part.toString('latin1').split('\n')
    if (hasSecret(new Uint8Array(Buffer.from(lines.filter(l => !l.startsWith('-')).map(l => l.slice(1)).join('\n'), 'latin1')))) {
      const head = part.subarray(0, Math.max(0, part.indexOf(10))).toString('utf8')
      found.push(/ "?b\/(.+?)"?$/.exec(head)?.[1] ?? head.slice(11))
    }
    at = next
  }
  return found
}

// ── what the Cloud answers ──

export type ImportState = { state: 'waiting' | 'receiving' | 'done' | 'over'; expiresAt: number | null }
/** An answer this computer cannot read is never `receiving`: nothing is sent on a guess. */
export function readImport(body: Record<string, unknown>): ImportState | null {
  const { state } = body
  if (state !== 'waiting' && state !== 'receiving' && state !== 'done' && state !== 'over') return null
  const at = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : NaN
  return { state, expiresAt: Number.isNaN(at) ? null : at }
}

/** A session that went to the Cloud, as the preferences keep it (`cloud.sent`, by conversation). */
export interface SentRecord {
  /** The session in the Cloud. */
  cloudId: string
  /** The row here. */
  rowId: string
  at: string
  /** Written BEFORE `committed` is said, gone with its answer: a restart in between says the same thing again. */
  commit?: { sha256: string; size: number; checkpointId: string }
  /** The Cloud has it and the local session could not be ended. */
  stillOpen?: true
}
