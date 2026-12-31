/**
 * cloud/handoff/op.ts — the `cloud-handoff` service op and the real computer behind it: the person's git and environment,
 * their projects folder, where each assistant keeps a conversation, and the record of what was already brought (in the
 * preferences, under `cloud.brought`, which only this module writes). With the launch switch off it answers nothing.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { cloudLaunched } from '../launch'
import type { CloudFetch } from '../client'
import type { SealedStore } from '../identity'
import type { Handoffs, HandoffLedger } from './service'
import type { HandoffCode } from './rules'

export const HANDOFF_OP = 'cloud-handoff'
/** The sessions remembered; the oldest go first. */
export const MAX_BROUGHT = 500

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
  unsafe_content: { pt: 'A sessão tem um arquivo que tentaria gravar fora da pasta dela. Nada foi gravado.', en: 'The session has a file that would write outside its folder. Nothing was saved.' },
  other_repo: { pt: 'O repositório da sessão não é o esperado. Nada foi gravado.', en: 'The repository of the session is not the expected one. Nothing was saved.' },
  clone_failed: { pt: 'O git deste computador não conseguiu clonar o repositório. Confira o seu acesso ao GitHub e tente de novo.', en: 'Git on this computer could not clone the repository. Check your GitHub access and try again.' },
  base_gone: { pt: 'O GitHub não tem mais o commit de onde a sessão partiu.', en: 'GitHub no longer has the commit the session started from.' },
  repo_failed: { pt: 'As mudanças da sessão não puderam ser aplicadas sobre o repositório. Nada foi gravado.', en: 'The changes of the session could not be applied to the repository. Nothing was saved.' },
  no_folder: { pt: 'Não há uma pasta livre para receber a sessão.', en: 'There is no free folder to put the session in.' },
  write_failed: { pt: 'Não foi possível gravar a sessão no disco. Confira o espaço livre.', en: 'Could not save the session to the disk. Check the free space.' },
}
export const handoffSentence = (code: string, lang: 'pt' | 'en'): string => (TEXT[code as HandoffCode] ?? TEXT.unavailable)[lang]

export interface HandoffHost { store: SealedStore; fetch?: CloudFetch }

let shared: { dir: string; fetch?: CloudFetch; handoffs: Promise<Handoffs> } | null = null

const ledger: HandoffLedger = {
  get: async id => (await (await import('../../preferences')).readPreferences()).cloud?.brought?.[id] ?? null,
  set: async (id, b) => {
    await (await import('../../preferences')).updatePreferences(p => {
      const all = Object.entries({ ...p.cloud?.brought, [id]: b }).sort((x, y) => (x[1].at < y[1].at ? 1 : -1)).slice(0, MAX_BROUGHT)
      return { cloud: { ...p.cloud, brought: Object.fromEntries(all) } }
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

export async function handleHandoffOp(h: Record<string, unknown>, host: HandoffHost): Promise<Reply> {
  const lang = h.lang === 'pt' ? 'pt' : 'en'
  if (!cloudLaunched()) return { ok: false, code: 'bad-request', sentence: 'bad request' }
  if (shared?.dir !== host.store.dir || shared.fetch !== host.fetch) shared = { dir: host.store.dir, fetch: host.fetch, handoffs: build(host) }
  const handoffs = await shared.handoffs
  const refuse = (r: { code: HandoffCode; retryAfter?: number }): Reply => ({ ok: false, code: r.code, sentence: handoffSentence(r.code, lang), ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) })
  if (h.action === 'list') {
    const r = await handoffs.list()
    if (!r.ok) return refuse(r)
    return { ...r, handoffs: r.handoffs.map(x => (x.job?.state === 'failed' ? { ...x, job: { ...x.job, sentence: handoffSentence(x.job.code, lang) } } : x)) }
  }
  if (h.action === 'bring' && typeof h.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(h.id)) {
    const r = await handoffs.bring(h.id)
    return r.ok ? r : refuse(r)
  }
  return { ok: false, code: 'bad-request', sentence: 'bad request' }
}
