/**
 * cloudStore.ts — ONE poll of `/api/cloud/status` for every Cloud surface (aside footer, chip, settings,
 * banners, dialogs), and the actions on it. A fast poll only while a sign-in is waiting.
 * Gated actions (words, key, confirm) go through the vault's door (`vaultPost`) so the vault's password
 * prompt and grant header work exactly as they do elsewhere.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createSharedPref } from './sharedPref'
import { forgetHostSlot } from './hostSlotSync'
import { vaultPost } from './vaultApi'
import { readCloudNotices, type CloudLogin, type CloudNotices, type CloudStatus, type ToCloud } from './cloudView'

export type CloudDialog = 'signin' | 'signout' | 'words' | 'recover' | null

interface State {
  status: CloudStatus | null
  /** The route is not there (an older server, or no host power): draw nothing. */
  absent: boolean
  dialog: CloudDialog
  /** A request in flight for the sign-in button. */
  starting: boolean
  error: string | null
}

let state: State = { status: null, absent: false, dialog: null, starting: false, error: null }
const listeners = new Set<() => void>()
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; for (const l of listeners) l() }

const SLOW_MS = 60_000
const FAST_MS = 2_000
let timer: ReturnType<typeof setTimeout> | null = null
let users = 0
let inFlight: Promise<void> | null = null

const waiting = () => state.status?.login?.phase === 'browser' || state.status?.login?.phase === 'code'

function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!users || state.absent) return
  timer = setTimeout(() => void refreshCloud(), waiting() ? FAST_MS : SLOW_MS)
}

export function refreshCloud(): Promise<void> {
  inFlight ??= (async () => {
    try {
      const r = await fetch('/api/cloud/status')
      if (r.status === 404 || r.status === 403) return set({ absent: true })
      if (!r.ok) return
      const status = await r.json() as CloudStatus
      if (status && typeof status.connected === 'boolean' && status.backup) set({ status, absent: false })
    } catch { /* keep what is on screen */ }
  })().finally(() => { inFlight = null; schedule() })
  return inFlight
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const snapshot = () => state

export function useCloud(): State {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    users++
    if (users === 1) void refreshCloud()
    return () => { users--; if (!users && timer) { clearTimeout(timer); timer = null } }
  }, [])
  return s
}

export const openCloudDialog = (dialog: CloudDialog) => set({ dialog, error: null })

export const cloudNoticesStore = createSharedPref<CloudNotices>({
  prefKey: 'cloudNotices',
  key: 'agentistics-cloud-notices',
  fallback: {},
  parse: readCloudNotices,
})
export function useCloudNotices(): CloudNotices {
  return useSyncExternalStore(cloudNoticesStore.subscribe, cloudNoticesStore.get, cloudNoticesStore.serverSnapshot)
}

/** A clock that ticks only while somebody needs it (the sign-in countdown). */
export function useNow(active: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(id)
  }, [active, everyMs])
  return now
}

async function post(path: string, body: unknown = {}): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const json = await r.json().catch(() => ({})) as Record<string, unknown>
    return { ok: r.ok && json.ok !== false, status: r.status, json }
  } catch {
    return { ok: false, status: 0, json: { code: 'network' } }
  }
}

const withLogin = (login: CloudLogin | null) => { if (state.status) set({ status: { ...state.status, login } }) }

/**
 * Start a sign-in. For a page on this computer the SERVER hands the sign-in URL to the system browser
 * (the restricted opener, which also serves the desktop shell, whose webview opens no tab); the dialog
 * always carries a plain link to the same URL, for when no browser was reached.
 */
export async function startSignIn(opts: { device?: boolean } = {}): Promise<void> {
  set({ dialog: 'signin', starting: true, error: null })
  withLogin(null)
  const r = await post('/api/cloud/login', opts.device ? { device: true } : {})
  const login = r.json.login as CloudLogin | undefined
  set({ starting: false })
  if (!r.ok || !login) {
    set({ error: String(r.json.sentence ?? r.json.code ?? '') })
    return
  }
  withLogin(login)
  if (login.phase === 'browser') await openSignInPage(login)
  schedule()
}

export async function openSignInPage(login: CloudLogin): Promise<void> {
  await post(`/api/cloud/login/${login.id}/open`)
}

export async function useDeviceCode(): Promise<void> {
  const id = state.status?.login?.id
  if (!id) return void startSignIn({ device: true })
  set({ starting: true })
  const r = await post(`/api/cloud/login/${id}/code`)
  set({ starting: false })
  if (r.ok) withLogin(r.json.login as CloudLogin)
  else set({ error: String(r.json.sentence ?? r.json.code ?? '') })
  schedule()
}

export async function closeSignIn(): Promise<void> {
  const l = state.status?.login
  set({ dialog: null, error: null })
  if (l) await post(`/api/cloud/login/${l.id}/cancel`)
  withLogin(null)
  void refreshCloud()
}

export async function signOut(): Promise<string | null> {
  const r = await post('/api/cloud/logout')
  // The host's pages go with the account: forget its module and load the app without it.
  if (r.ok && forgetHostSlot()) { window.location.reload(); return null }
  await refreshCloud()
  return r.ok ? null : String(r.json.sentence ?? r.json.code ?? '')
}

export async function setDestination(mode: ToCloud): Promise<boolean> {
  const before = state.status
  if (before) set({ status: { ...before, backup: { ...before.backup, toCloud: mode } } })
  const r = await post('/api/cloud/destination', { mode })
  if (!r.ok && before) set({ status: before })
  await refreshCloud()
  return r.ok
}

/** (1.6) One of this machine's consent switches. */
export async function setFlow(flow: 'metrics' | 'sessionTitles' | 'backup', on: boolean): Promise<string | null> {
  const r = await post('/api/cloud/consent', { flow, on })
  await refreshCloud()
  return r.ok ? null : String(r.json.sentence ?? r.json.code ?? '')
}

/** D2: "Accept sessions requested from afar" — kept on THIS computer, off until the person turns it on here. `null` = could not be read. */
export async function readRemoteSessions(): Promise<boolean | null> {
  try {
    const r = await fetch('/api/cloud/remote-sessions', { credentials: 'same-origin' })
    const j = await r.json() as { ok?: boolean; on?: boolean }
    return r.ok && j.ok === true ? j.on === true : null
  } catch { return null }
}
export async function setRemoteSessions(on: boolean): Promise<string | null> {
  const r = await post('/api/cloud/remote-sessions', { on })
  return r.ok ? null : String(r.json.sentence ?? r.json.code ?? '')
}

/** The account page where computers are removed: opened here by the system browser (the desktop shell has no tabs). */
export const openManagePage = async (): Promise<boolean> => (await post('/api/cloud/manage/open')).ok

export interface WordsHandout { handle: string; words: string[]; positions: number[] }

export async function showWords(): Promise<{ ok: true; handout: WordsHandout } | { ok: false; sentence: string }> {
  const r = await vaultPost<WordsHandout>('/api/cloud/words', {})
  return r.ok ? { ok: true, handout: { handle: r.handle, words: r.words, positions: r.positions } } : { ok: false, sentence: r.sentence || r.code }
}

export async function confirmCloudWords(handle: string, typed: string[]): Promise<{ ok: true } | { ok: false; code: string; sentence: string }> {
  const r = await vaultPost('/api/cloud/words/confirm', { handle, typed })
  if (r.ok) await refreshCloud()
  return r.ok ? { ok: true } : { ok: false, code: r.code, sentence: r.sentence || r.code }
}

export async function recoverWithWords(words: string): Promise<{ ok: true } | { ok: false; sentence: string }> {
  const r = await vaultPost('/api/cloud/keys/recover', { words })
  if (r.ok) await refreshCloud()
  return r.ok ? { ok: true } : { ok: false, sentence: r.sentence || r.code }
}

export async function confirmDestination(): Promise<{ ok: true } | { ok: false; sentence: string }> {
  const r = await vaultPost('/api/cloud/confirm', {})
  if (r.ok) await refreshCloud()
  return r.ok ? { ok: true } : { ok: false, sentence: r.sentence || r.code }
}

/** Test seam. */
export function __setCloudState(patch: Partial<State>): void { set(patch) }
