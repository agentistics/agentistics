/**
 * cloud/handoff/op.ts — the `cloud-handoff` service op and the real computer behind it: the person's git and environment,
 * their projects folder, where each assistant keeps a conversation, and the record of what was already brought (in the
 * preferences, under `cloud.brought`, which only this module writes). With the launch switch off it answers nothing.
 *
 * Residual risk, accepted: the lock on a folder not checked yet holds for what agentistics itself opens. `claude` started by
 * hand in a terminal is held only by Claude's own trust question, and a folder that was moved, or a git worktree made from
 * it, is another path and is not held.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { cloudLaunched } from '../launch'
import type { CloudFetch } from '../client'
import type { SealedStore } from '../identity'
import { isWriting, type Handoffs, type HandoffLedger } from './service'
import { discardCutOff, folderState } from './extract'
import { awaitsReview, type BroughtFolder, type HandoffCode } from './rules'

export const HANDOFF_OP = 'cloud-handoff'
/** Above this the record is large enough to say so in the log. It is never cut: a forgotten session would accept an old point again. */
export const MANY_BROUGHT = 2_000

type Reply = { ok: true } & Record<string, unknown> | { ok: false; code: string; sentence: string; retryAfter?: number }

const TEXT: Record<HandoffCode, { pt: string; en: string }> = {
  not_connected: { pt: 'Este computador não está conectado à sua conta.', en: 'This computer is not connected to your account.' },
  pair_again: { pt: 'A sua conta não reconhece mais este computador. Conecte-o de novo em Configurações.', en: 'Your account no longer recognizes this computer. Connect it again in Settings.' },
  cooling: { pt: 'Muitos pedidos seguidos. Tente de novo em alguns minutos.', en: 'Too many requests in a row. Try again in a few minutes.' },
  unknown_handoff: { pt: 'Esse pedido não está mais aberto para este computador.', en: 'That request is no longer open for this computer.' },
  handoff_over: { pt: 'Esse pedido venceu ou foi cancelado. Peça para levar de novo.', en: 'That request expired or was canceled. Ask to take it again.' },
  busy: { pt: 'Há sessões demais na fila. Espere as primeiras terminarem.', en: 'Too many sessions are waiting. Let the first ones finish.' },
  unavailable: { pt: 'O serviço não conseguiu entregar a sessão agora. Tente de novo.', en: 'The service could not deliver the session right now. Try again.' },
  unreachable: { pt: 'Não foi possível baixar a sessão. Verifique a internet e tente de novo.', en: 'Could not download the session. Check the internet connection and try again.' },
  old_seq: { pt: 'Este ponto da sessão já foi trazido para este computador.', en: 'This point of the session was already brought to this computer.' },
  bad_checkpoint: { pt: 'O conteúdo recebido não confere com a sessão pedida. Nada foi gravado.', en: 'What arrived does not match the session asked for. Nothing was saved.' },
  unsafe_content: { pt: 'A sessão tem um arquivo ou atalho que sai da pasta dela. Nada foi gravado.', en: 'The session has a file or a link that leads outside its folder. Nothing was saved.' },
  other_repo: { pt: 'O repositório da sessão não é o esperado. Nada foi gravado.', en: 'The repository of the session is not the expected one. Nothing was saved.' },
  clone_failed: { pt: 'O git deste computador não conseguiu clonar o repositório. Confira o seu acesso ao GitHub e tente de novo.', en: 'Git on this computer could not clone the repository. Check your GitHub access and try again.' },
  base_gone: { pt: 'O GitHub não tem mais o commit de onde a sessão partiu.', en: 'GitHub no longer has the commit the session started from.' },
  repo_failed: { pt: 'As mudanças da sessão não puderam ser aplicadas sobre o repositório. Nada foi gravado.', en: 'The changes of the session could not be applied to the repository. Nothing was saved.' },
  no_folder: { pt: 'Não há uma pasta livre para receber a sessão.', en: 'There is no free folder to put the session in.' },
  write_failed: { pt: 'Não foi possível gravar a sessão no disco. Confira o espaço livre.', en: 'Could not save the session to the disk. Check the free space.' },
  too_many_files: { pt: 'A sessão tem arquivos demais. Nada foi gravado.', en: 'The session has too many files. Nothing was saved.' },
  not_reviewable: { pt: 'Essa pasta não está esperando a sua conferência.', en: 'That folder is not waiting for you to check it.' },
  not_removed: { pt: 'Não foi possível apagar a pasta. Ela continua fechada; apague à mão ou tente de novo.', en: 'Could not delete the folder. It stays closed; delete it by hand or try again.' },
}
export const handoffSentence = (code: string, lang: 'pt' | 'en'): string => (TEXT[code as HandoffCode] ?? TEXT.unavailable)[lang]

export interface HandoffHost { store: SealedStore; fetch?: CloudFetch }

let shared: { dir: string; fetch?: CloudFetch; handoffs: Promise<Handoffs> } | null = null

const ledger: HandoffLedger = {
  get: async id => (await (await import('../../preferences')).readPreferences()).cloud?.brought?.[id] ?? null,
  set: async (id, b, path, folder) => {
    await (await import('../../preferences')).updatePreferences(p => {
      const brought = { ...p.cloud?.brought, [id]: b }
      const n = Object.keys(brought).length
      if (n > MANY_BROUGHT) console.warn(`[cloud] ${n} brought sessions are remembered in the preferences`)
      return { cloud: { ...p.cloud, brought, broughtFolders: { ...p.cloud?.broughtFolders, [path]: folder } } }
    })
  },
  hold: async (path, folder) => {
    await (await import('../../preferences')).updatePreferences(p => ({ cloud: { ...p.cloud, broughtFolders: { ...p.cloud?.broughtFolders, [path]: folder } } }))
  },
  release: async path => {
    await (await import('../../preferences')).updatePreferences(p => {
      const { [path]: _, ...rest } = p.cloud?.broughtFolders ?? {}
      return { cloud: { ...p.cloud, broughtFolders: rest } }
    })
  },
}

async function build(host: HandoffHost): Promise<Handoffs> {
  const [{ createHandoffs }, { bunExec }, { gitEnv }, { projectsFolder }, disk, os, config, { loadConsolidated }, { encodeProjectDir }] = await Promise.all([
    import('./service'), import('../../remote-runner/exec'), import('./repo'), import('./rules'), import('./extract'), import('node:os'), import('../../config'), import('../../consolidate'), import('../../sessions/chat-tail'),
  ])
  return createHandoffs({
    ...host, ledger, exec: bunExec, gitEnv: () => gitEnv(process.env), tmp: os.tmpdir(),
    projectsFolder: async repo => {
      const known = [...(await loadConsolidated().catch(() => new Map<string, never>())).values()] as { project_path?: string; git_remote?: string }[]
      const paths = new Map(known.flatMap(s => (s.project_path ? [[s.project_path, s.git_remote] as const] : [])))
      const usable = (dir: string) => dir.startsWith(join(config.HOME_DIR, '/')) && disk.isRealFolder(dir) && disk.isFree(join(dir, '.git'))
      return disk.realFolder(projectsFolder([...paths].map(([path, remote]) => ({ path, ...(remote ? { remote } : {}) })), repo, config.HOME_DIR, usable))
    },
    conversationFolder: async (harness, folder) => {
      if (harness === 'claude') return disk.inExisting(config.PROJECTS_DIR, encodeProjectDir(folder))
      // Gemini names a project's folder after the hash of its path; continuing there is not promised (D4).
      if (harness === 'gemini') return disk.inExisting(join(config.GEMINI_DIR, 'tmp'), createHash('sha256').update(folder).digest('hex'))
      return null
    },
  })
}

const records = async (): Promise<Record<string, BroughtFolder>> => (await (await import('../../preferences')).readPreferences()).cloud?.broughtFolders ?? {}

/** Forgets the records whose folder is no longer on the disk, and answers the ones left. */
async function pruned(): Promise<Record<string, BroughtFolder>> {
  const stale = (path: string, f: BroughtFolder) => !isWriting(path) && folderState(path, f) !== 'same'
  let all = await records()
  if (!Object.entries(all).some(([path, f]) => stale(path, f))) return all
  await (await import('../../preferences')).updatePreferences(p => {
    all = Object.fromEntries(Object.entries(p.cloud?.broughtFolders ?? {}).filter(([path, f]) => !stale(path, f)))
    return { cloud: { ...p.cloud, broughtFolders: all } }
  })
  return all
}

/** The folders closed until the person acts: files not confirmed yet, or a bring that was cut off (`arriving`). */
async function waiting(): Promise<(BroughtFolder & { folder: string })[]> {
  return Object.entries(await pruned()).filter(([path, f]) => awaitsReview(f) && !isWriting(path))
    .map(([folder, { dev: _d, ino: _i, conversation: _c, ...f }]) => ({ folder, ...f })).sort((a, b) => (a.at < b.at ? 1 : -1))
}

/** Deletes a bring that was cut off: only the folders made for it, then its record. */
async function clear(folder: string): Promise<HandoffCode | null> {
  const f = (await records())[folder]
  if (!f?.arriving || isWriting(folder)) return 'not_reviewable'
  try { discardCutOff(folder, f) } catch { return 'not_removed' }
  await ledger.release(folder)
  return null
}

/** The person read the list, on this computer: from here on the folder opens as any other. */
async function reviewed(folder: string): Promise<boolean> {
  let done = false
  await (await import('../../preferences')).updatePreferences(p => {
    const f = p.cloud?.broughtFolders?.[folder]
    if (!f || f.arriving || !awaitsReview(f)) return {}
    done = true
    return { cloud: { ...p.cloud, broughtFolders: { ...p.cloud!.broughtFolders, [folder]: { ...f, reviewedAt: new Date().toISOString() } } } }
  })
  return done
}

export async function handleHandoffOp(h: Record<string, unknown>, host: HandoffHost): Promise<Reply> {
  const lang = h.lang === 'pt' ? 'pt' : 'en'
  if (!cloudLaunched()) return { ok: false, code: 'bad-request', sentence: 'bad request' }
  // Before the account is looked at: a folder already here is the person's to confirm, connected or not.
  if (h.action === 'reviewed' && typeof h.folder === 'string') return await reviewed(h.folder) ? { ok: true } : { ok: false, code: 'not_reviewable', sentence: handoffSentence('not_reviewable', lang) }
  if (h.action === 'clear' && typeof h.folder === 'string') {
    const code = await clear(h.folder)
    return code ? { ok: false, code, sentence: handoffSentence(code, lang) } : { ok: true }
  }
  if (shared?.dir !== host.store.dir || shared.fetch !== host.fetch) shared = { dir: host.store.dir, fetch: host.fetch, handoffs: build(host) }
  const handoffs = await shared.handoffs
  const refuse = (r: { code: HandoffCode; retryAfter?: number }): Reply => ({ ok: false, code: r.code, sentence: handoffSentence(r.code, lang), ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) })
  if (h.action === 'list') {
    const [r, folders] = [await handoffs.list(), await waiting()]
    if (!r.ok) return folders.length > 0 ? { ok: true, machineId: '', handoffs: [], folders, problem: handoffSentence(r.code, lang) } : refuse(r)
    return { ...r, folders, handoffs: r.handoffs.map(x => (x.job?.state === 'failed' ? { ...x, job: { ...x.job, sentence: handoffSentence(x.job.code, lang) } } : x)) }
  }
  if (h.action === 'bring' && typeof h.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(h.id)) {
    const r = await handoffs.bring(h.id)
    return r.ok ? r : refuse(r)
  }
  return { ok: false, code: 'bad-request', sentence: 'bad request' }
}
