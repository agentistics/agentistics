import { useEffect, useState } from 'react'
import { ConfirmModal, DialogActions, dialogButtonStyle } from '../../pages/settings/primitives'
import { decideVaultUse, pendingVaultUseRequests, type VaultUseRequest } from '../../lib/vaultApi'
import { useIsMobile } from '../../hooks/useIsMobile'
import { phoneGesture } from '../../lib/passkey'
import { refreshVaultWatch, useVaultWatch } from '../../lib/vaultWatch'
import { pollVaultUseRequests } from '../../lib/vaultUsePolling'
import { ensureVaultOpen } from './VaultUnlockHost'
import { pt_ } from '../../lib/personalText'
import { grantWithPlaces, listGrantAsks, personalGrantFor, placeOfRef, settleGrantAsk, vaultPlacesSource, type GrantAsk, type Place } from '../../lib/vaultPlaces'

/** The words of one request — pure, so the card can be read in both languages without a browser. */
export function useRequestWords(request: VaultUseRequest, lang: 'pt' | 'en', busy = false) {
  const pt = lang === 'pt'
  const command = request.command ? `\n\n${request.command}` : ''
  return {
    title: pt ? 'Um agente quer usar um segredo' : 'An agent wants to use a secret',
    message: `${request.sessionTitle} (${request.harness}) — ${request.name} · ${request.field}${command}${request.flags.length ? `\n\n${pt ? 'Pode guardar o segredo.' : 'This command may keep the secret.'}` : ''}`,
    confirm: busy ? (pt ? 'Confirmando…' : 'Confirming…') : (pt ? 'Aprovar' : 'Approve'),
    cancel: pt ? 'Negar' : 'Deny',
  }
}

/** Uses the app's shared confirmation card. Deny never asks a gesture; Approve does (the server raises it). */
export function UseRequestDialog({ request, lang, busy, onDecide, onClose }: { request: VaultUseRequest; lang: 'pt' | 'en'; busy: boolean; onDecide: (approve: boolean) => void; onClose: () => void }) {
  const w = useRequestWords(request, lang, busy)
  const isMobile = useIsMobile()
  // Esc / backdrop only CLOSE the card (the request stays pending); only the explicit Deny button revokes.
  const footer = (
    <DialogActions>
      <button data-agx-write type="button" disabled={busy} onClick={() => onDecide(false)} style={dialogButtonStyle('secondary', isMobile, busy)}>{w.cancel}</button>
      <button data-agx-write type="button" disabled={busy} onClick={() => onDecide(true)} style={dialogButtonStyle('primary', isMobile, busy)}>{w.confirm}</button>
    </DialogActions>
  )
  return <ConfirmModal open title={w.title} message={w.message} confirmLabel={w.confirm} cancelLabel={w.cancel} onConfirm={() => onDecide(true)} onCancel={onClose} footer={footer} tone="default" />
}

/** One card at a time. */
export function VaultUseRequestCard({ lang }: { lang: 'pt' | 'en' }) {
  const [requests, setRequests] = useState<VaultUseRequest[]>([])
  const [busy, setBusy] = useState(false)
  const { lock } = useVaultWatch(true)
  useEffect(() => pollVaultUseRequests({
    open: lock === 'open',
    load: pendingVaultUseRequests,
    onRequests: setRequests,
    onRefused: () => { void refreshVaultWatch() },
  }), [lock])
  const [hidden, setHidden] = useState<Record<string, number>>({})
  const request = requests.find(r => !((hidden[r.id] ?? 0) > Date.now()))
  if (lock !== 'open' || !request) return null
  const rid = request.id
  const decide = async (approve: boolean) => {
    setBusy(true)
    const r = await decideVaultUse(request.id, approve, phoneGesture)
    setBusy(false)
    // A refused gesture leaves the request standing (it is still pending on the server); the poll redraws it.
    if (r.ok) setRequests(current => current.filter(x => x.id !== request.id))
  }
  return <UseRequestDialog request={request} lang={lang} busy={busy} onDecide={a => { void decide(a) }} onClose={() => setHidden(h => ({ ...h, [rid]: Date.now() + 30_000 }))} />
}

// ── COFRE.M3: an agent ASKS for references (the vault MCP tool, what=request-grant) ─────────────────────

const PLACE_WORD: Record<Place, { pt: string; en: string }> = { personal: { pt: 'Pessoal', en: 'Personal' }, ws: { pt: 'Workspace', en: 'Workspace' }, org: { pt: 'Organização', en: 'Organization' } }

/**
 * The words of one ask — pure. Each reference names its PLACE (§4 prefixes). Organization and workspace references
 * are granted HERE, through the Cloud and its account step-up, for the asking session's own id (§6); a personal
 * reference is chosen in that session's `:vault` picker, so the card says so instead of guessing an item.
 */
export function grantAskWords(ask: GrantAsk, lang: 'pt' | 'en', busy = false) {
  const pt = lang === 'pt'
  const lines = ask.refs.map(r => `${r} · ${PLACE_WORD[placeOfRef(r)][lang]}`)
  const personal = ask.refs.some(r => placeOfRef(r) === 'personal')
  const remote = ask.refs.some(r => placeOfRef(r) !== 'personal')
  const note = personal ? (pt ? 'Segredos pessoais: escolha-os no seletor :vault da sessão.' : "Personal secrets: pick them in the session's :vault picker.") : ''
  const who = `${pt ? 'Sessão' : 'Session'} ${ask.sessionId.slice(0, 12)}${ask.reason ? ` — ${ask.reason}` : ''}`
  return {
    title: pt ? 'Um agente quer usar um segredo' : 'An agent wants to use a secret',
    message: `${who}\n\n${lines.join('\n')}${note ? `\n\n${note}` : ''}`,
    confirm: busy ? (pt ? 'Liberando…' : 'Granting…') : remote ? (pt ? 'Liberar' : 'Grant') : (pt ? 'Entendi' : 'Got it'),
    cancel: pt ? 'Negar' : 'Deny',
    remote,
  }
}

type AskDoors = { source: ReturnType<typeof vaultPlacesSource>; personal: typeof personalGrantFor; grant: typeof grantWithPlaces; /** The existing unlock flow: true once the vault is open. */ unlock?: () => Promise<boolean> }
/** Grant an ask's organization / workspace references (the Cloud grant for the ASKING session's id, then the record). */
export async function grantAsk(ask: GrantAsk, doors: AskDoors = { source: vaultPlacesSource(), personal: personalGrantFor, grant: grantWithPlaces, unlock: () => ensureVaultOpen() }, lang: 'pt' | 'en' = 'en'): Promise<{ ok: boolean; missing: string[]; sentence?: string }> {
  const wanted = ask.refs.filter(r => placeOfRef(r) !== 'personal')
  if (wanted.length === 0) return { ok: true, missing: [] }
  let view = await doors.source.load()
  // On this computer the Cloud login is sealed by the personal vault: a locked one asks for the unlock (the existing
  // flow), reads again, and only then says so in words — never the generic "not granted".
  if (view.state === 'locked') {
    if (await (doors.unlock ?? (async () => false))()) view = await doors.source.load()
    if (view.state === 'locked') return { ok: false, missing: wanted, sentence: pt_('remoteLockedMachine', lang) }
  }
  const keys = view.state === 'ready' ? view.keys : []
  const remote = keys.filter(k => wanted.includes(k.ref)).map(k => ({ id: k.id, name: k.name, place: k.place, ref: k.ref }))
  const missing = wanted.filter(r => !remote.some(k => k.ref === r))
  if (remote.length === 0) return { ok: false, missing }
  const r = await doors.grant({ sessionId: ask.sessionId, remote, source: doors.source, personal: doors.personal(ask.sessionId, [], []) })
  return r.ok ? { ok: true, missing } : { ok: false, missing, sentence: r.sentence }
}

/** One ask at a time, beside the use card. Shown whether or not the personal vault is open (r3). */
export function VaultGrantAskCard({ lang }: { lang: 'pt' | 'en' }) {
  const [asks, setAsks] = useState<GrantAsk[]>([])
  const [busy, setBusy] = useState(false)
  const [hidden, setHidden] = useState<Record<string, number>>({})
  const [note, setNote] = useState<string | null>(null)
  const isMobile = useIsMobile()
  useEffect(() => {
    let alive = true
    const tick = () => { void listGrantAsks().then(r => { if (alive && r.ok) setAsks(r.requests) }).catch(() => {}) }
    tick()
    const id = setInterval(tick, 10_000)
    return () => { alive = false; clearInterval(id) }
  }, [])
  const ask = asks.find(a => !((hidden[a.id] ?? 0) > Date.now()))
  if (!ask) return null
  const w = grantAskWords(ask, lang, busy)
  const settle = async () => { await settleGrantAsk(ask.id); setAsks(cur => cur.filter(x => x.id !== ask.id)) }
  const decide = async (approve: boolean) => {
    if (!approve || !w.remote) { await settle(); return }
    setBusy(true)
    const r = await grantAsk(ask, undefined, lang).finally(() => setBusy(false))
    if (!r.ok) { setNote(r.sentence || (lang === 'pt' ? 'Não foi liberado. Confirme na Agentistics Cloud.' : 'Not granted. Confirm it in Agentistics Cloud.')); return }
    setNote(null)
    await settle()
  }
  const footer = (
    <DialogActions>
      <button data-agx-write type="button" disabled={busy} onClick={() => { void decide(false) }} style={dialogButtonStyle('secondary', isMobile, busy)}>{w.cancel}</button>
      <button data-agx-write type="button" data-vault-grant-ask disabled={busy} onClick={() => { void decide(true) }} style={dialogButtonStyle('primary', isMobile, busy)}>{w.confirm}</button>
    </DialogActions>
  )
  return <ConfirmModal open title={w.title} message={note ? `${w.message}\n\n${note}` : w.message} confirmLabel={w.confirm} cancelLabel={w.cancel}
    onConfirm={() => { void decide(true) }} onCancel={() => setHidden(h => ({ ...h, [ask.id]: Date.now() + 30_000 }))} footer={footer} tone="default" />
}
