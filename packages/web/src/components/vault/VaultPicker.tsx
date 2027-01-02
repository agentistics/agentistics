import { AgentisticsLoader } from '../../components/AgentisticsLoader'
/**
 * The `:vault` picker (VAULT.PERSONAL §8.5): choose credentials and/or whole groups to hand to THIS
 * session's agent. Metadata only — no value is ever fetched here. A locked vault runs the unlock first
 * (the vault's own confirmation); a list that needs a proof asks for it (COFRE.DESBLOQUEIO: never a code).
 * Full screen on a phone.
 */
import { useEffect, useMemo, useState } from 'react'
import { Folder, KeyRound } from 'lucide-react'
import { Err, card, input, overlay } from '../dialogStyles'
import { loadVault, stepUp } from '../../lib/vaultApi'
import { VaultStage } from './VaultStage'
import { Checkbox, DialogActions, dialogButtonStyle } from '../../pages/settings/primitives'
import { filterPersonal, listPersonal, type PersonalGroup, type PersonalMeta } from '../../lib/vaultPersonal'
import { stripVaultTrigger, type VaultSelection } from '../../lib/vaultChip'
import { pt_, type PKey } from '../../lib/personalText'
import { useEscapeOwner } from '../../lib/overlayStack'
import { vaultPlacesSource, type RemoteKey } from '../../lib/vaultPlaces'
import { ModalPortal } from '../ModalPortal'

type Lang = 'en' | 'pt'
const T = {
  title: { en: 'Hand secrets to this session', pt: 'Liberar segredos para esta sessão' },
  intro: {
    en: 'The agent gets REFERENCES (vault://…) and uses them in commands; it never sees a value, and any value that shows up in an output is replaced. Sending is immediate when the vault is open, unless a credential requires step-up confirmation.',
    pt: 'O agente recebe REFERÊNCIAS (vault://…) e as usa nos comandos; ele nunca vê um valor, e qualquer valor que aparecer numa saída é trocado. Enviar é imediato com o cofre aberto, salvo quando uma credencial exige confirmação adicional.',
  },
  proofAsk: { en: 'The list needs you to confirm it is you.', pt: 'A lista precisa que você confirme que é você.' },
  confirmCode: { en: 'Confirm it is you', pt: 'Confirmar que sou eu' },
  search: { en: 'Search…', pt: 'Buscar…' },
  groups: { en: 'Groups', pt: 'Grupos' },
  items: { en: 'Credentials', pt: 'Credenciais' },
  none: { en: 'Your vault has no secrets yet. Add them on the Vault page.', pt: 'O seu cofre ainda não tem segredos. Adicione na página Cofre.' },
  confirm: { en: 'Confirm', pt: 'Confirmar' },
  clear: { en: 'Remove from the message', pt: 'Tirar da mensagem' },
  cancel: { en: 'Cancel', pt: 'Cancelar' },
  failed: { en: 'Could not read the vault on this computer.', pt: 'Não foi possível ler o cofre neste computador.' },
  count: { en: '{n} secret(s) in the group', pt: '{n} segredo(s) no grupo' },
  remote: { en: 'Organization and workspace · use only', pt: 'Organização e workspace · só uso' },
  remoteNote: { en: 'Granted with your Agentistics Cloud account confirmation.', pt: 'Liberadas com a confirmação da sua conta Agentistics Cloud.' },
  // COFRE.M3 r2: this machine only reads the names; the grant itself is made in the Cloud (its step-up). Said
  // BEFORE the pick, in the same words the composer uses if it is tried anyway (`grantInCloud`).
  remoteNoteMachine: { en: 'Organization and workspace keys are granted in Agentistics Cloud, with your account confirmation. Nothing is granted from this computer.', pt: 'Chaves da organização e do workspace são concedidas na Agentistics Cloud, com a confirmação da sua conta. Nada é concedido deste computador.' },
  place_org: { en: 'Organization', pt: 'Organização' },
  place_ws: { en: 'Workspace', pt: 'Workspace' },
} as const
const t = (k: keyof typeof T, lang: Lang, n?: number) => T[k][lang].replace('{n}', String(n ?? ''))

function Shell({ isMobile, title, onClose, children }: { isMobile: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  useEscapeOwner(true, onClose)
  const o: React.CSSProperties = isMobile ? { ...overlay, padding: 0, zIndex: 3000 } : { ...overlay, zIndex: 3000 }
  const c: React.CSSProperties = isMobile
    ? { ...card, maxWidth: 'none', width: '100%', height: 'calc(100dvh / var(--ui-zoom, 1))', maxHeight: 'calc(100dvh / var(--ui-zoom, 1))', borderRadius: 0, border: 'none', overflowY: 'auto', boxSizing: 'border-box' }
    : { ...card, maxWidth: 520, maxHeight: 'calc(88vh / var(--ui-zoom, 1))', overflowY: 'auto', boxSizing: 'border-box' }
  return (
    <ModalPortal z={3000}><div style={o} role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div style={c} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700, marginBottom: 8 }}><KeyRound size={16} /> {title}</div>
        {children}
      </div>
    </div></ModalPortal>
  )
}

/** The list owes a proof: one button — the service raises the gesture, or the vault-password prompt asks. */
function ProofAsk({ lang, isMobile, onProof, error }: { lang: Lang; isMobile: boolean; onProof: () => Promise<void>; error?: string | null }) {
  const [busy, setBusy] = useState(false)
  return (
    <form onSubmit={e => { e.preventDefault(); if (!busy) { setBusy(true); void onProof().finally(() => setBusy(false)) } }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 8 }}>{t('proofAsk', lang)}</div>
      {error && <Err text={error} />}
      <DialogActions>
        <button data-agx-write type="submit" disabled={busy} style={dialogButtonStyle('primary', isMobile, busy)}>{busy && <AgentisticsLoader size={14} />} {t('confirmCode', lang)}</button>
      </DialogActions>
    </form>
  )
}

export function VaultPicker({ lang, isMobile, initial, onConfirm, onClear, onClose }: {
  lang: Lang; isMobile: boolean; initial: VaultSelection | null
  onConfirm: (sel: VaultSelection) => void; onClear: () => void; onClose: () => void
}) {
  type Phase = 'loading' | 'locked' | 'list-code' | 'ready' | 'failed'
  const [phase, setPhase] = useState<Phase>('loading')
  const [items, setItems] = useState<PersonalMeta[]>([])
  const [groups, setGroups] = useState<PersonalGroup[]>([])
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<Set<string>>(() => new Set(initial?.items.map(i => i.id) ?? []))
  const [pickG, setPickG] = useState<Set<string>>(() => new Set(initial?.groups.map(g => g.id) ?? []))
  const [error, setError] = useState<string | null>(null)
  // COFRE.M3: the organization and workspace keys — read with the Cloud login, which on this computer is sealed by the
  // personal vault: a locked vault shows the unlock below, and the keys are read again once it opens (`phase`).
  // Empty (no Cloud login) = the picker is exactly as before.
  const [remote, setRemote] = useState<RemoteKey[]>([])
  const [pickR, setPickR] = useState<Set<string>>(() => new Set(initial?.remote?.map(r => r.id) ?? []))
  const [remoteSource, setRemoteSource] = useState<'cloud' | 'machine'>('machine')
  useEffect(() => { void vaultPlacesSource().load().then(v => { setRemote(v.state === 'ready' ? v.keys : []); setRemoteSource(v.source) }).catch(() => setRemote([])) }, [phase === 'ready'])  // eslint-disable-line react-hooks/exhaustive-deps

  const load = async () => {
    const v = await loadVault()
    if (v.kind === 'failed') { setPhase('failed'); return }
    if (v.view.state !== 'open') { setPhase('locked'); return }
    const r = await listPersonal()
    if (r.ok) { setItems(r.items.filter(i => !i.deletedAt)); setGroups(r.groups); setPhase('ready'); return }
    setPhase(r.code === 'stepup-required' || r.status === 401 ? 'list-code' : 'failed')
  }
  useEffect(() => { void load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => filterPersonal(items, groups, { q, kind: 'all', groupId: 'all', trash: false }), [items, groups, q])
  const toggle = (set: Set<string>, id: string, upd: (s: Set<string>) => void) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); upd(n) }
  const remotePicked = remote.filter(r => pickR.has(r.id)).map(r => ({ id: r.id, name: r.name, place: r.place, ref: r.ref }))
  const confirm = () => onConfirm({
    items: items.filter(i => pick.has(i.id)).map(i => ({ id: i.id, name: i.name })),
    groups: groups.filter(g => pickG.has(g.id)).map(g => ({ id: g.id, name: g.name })),
    ...(remotePicked.length > 0 ? { remote: remotePicked } : {}),
  })
  // The personal list needs the vault; the remote one does not — Confirm is offered whenever something can be chosen.
  const canConfirm = phase === 'ready' || remote.length > 0
  const nothing = pick.size === 0 && pickG.size === 0 && remotePicked.length === 0
  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, padding: isMobile ? '10px 4px' : '6px 4px', minHeight: isMobile ? 44 : undefined, cursor: 'pointer', borderTop: '1px solid var(--border)' }

  return (
    <Shell isMobile={isMobile} title={t('title', lang)} onClose={onClose}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 10 }}>{t('intro', lang)}</div>
      {phase === 'loading' && <AgentisticsLoader size={14} />}
      {phase === 'failed' && <Err text={t('failed', lang)} />}
      {/* §10: the shared unlock — this computer's own confirmation here, the phone's biometrics on a phone. */}
      {phase === 'locked' && <VaultStage lang={lang} isMobile={isMobile} compact onOpened={() => { void load() }} />}
      {phase === 'list-code' && <ProofAsk lang={lang} isMobile={isMobile} error={error} onProof={async () => { const r = await stepUp(); if (!r.ok) { setError(r.sentence); return } setError(null); await load() }} />}
      {phase === 'ready' && (
        <>
          {items.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>{t('none', lang)}</div> : (
            <>
              <input value={q} onChange={e => setQ(stripVaultTrigger(e.target.value))} placeholder={t('search', lang)} aria-label={t('search', lang)} autoFocus
                style={{ ...input, letterSpacing: 'normal', minHeight: isMobile ? 44 : undefined }} />
              {groups.length > 0 && <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '8px 0 2px' }}>{t('groups', lang)}</div>}
              {groups.filter(g => !q || g.name.toLowerCase().includes(q.toLowerCase())).map(g => (
                <div key={g.id} style={row} onClick={() => toggle(pickG, g.id, setPickG)}>
                  <Checkbox checked={pickG.has(g.id)} onChange={() => toggle(pickG, g.id, setPickG)} label="" ariaLabel={g.name} />
                  <Folder size={14} style={{ color: 'var(--anthropic-orange)' }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13.5 }}>{g.name}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{t('count', lang, items.filter(i => i.groupId === g.id).length)}</span>
                </div>
              ))}
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '10px 0 2px' }}>{t('items', lang)}</div>
              {shown.map(i => (
                <div key={i.id} style={row} onClick={() => toggle(pick, i.id, setPick)}>
                  <Checkbox checked={pick.has(i.id)} onChange={() => toggle(pick, i.id, setPick)} label="" ariaLabel={i.name} />
                  <KeyRound size={14} style={{ color: 'var(--anthropic-orange)' }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, overflowWrap: 'anywhere' }}>{i.name}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{pt_(`kind_${i.kind}` as PKey, lang)}</span>
                </div>
              ))}
            </>
          )}
        </>
      )}
      {remote.length > 0 && (
        <div data-vault-picker-remote>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '12px 0 2px' }}>{t('remote', lang)}</div>
          <div data-vault-picker-remote-note={remoteSource} style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5, marginBottom: 2 }}>{t(remoteSource === 'machine' ? 'remoteNoteMachine' : 'remoteNote', lang)}</div>
          {remote.filter(r => !q || r.name.toLowerCase().includes(q.toLowerCase())).map(r => (
            <div key={r.id} style={row} onClick={() => toggle(pickR, r.id, setPickR)}>
              <Checkbox checked={pickR.has(r.id)} onChange={() => toggle(pickR, r.id, setPickR)} label="" ariaLabel={r.name} />
              <KeyRound size={14} style={{ color: 'var(--anthropic-orange)' }} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, overflowWrap: 'anywhere' }}>{r.name}</span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{t(r.place === 'org' ? 'place_org' : 'place_ws', lang)}</span>
            </div>
          ))}
        </div>
      )}
      {/* Pinned to the bottom of the scrolling card: with 50+ secrets, "Confirm" must not sit at the
          end of the list (owner 08/10). Bottom/padding cancel the card's 22px padding. */}
      <div style={{ position: 'sticky', bottom: -22, margin: '0 -22px -22px', padding: '0 22px 22px', background: 'var(--bg-card)', borderTop: '1px solid var(--border)' }}>
        <DialogActions>
          <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel', lang)}</button>
          {canConfirm && initial && <button type="button" onClick={onClear} style={dialogButtonStyle('secondary', isMobile)}>{t('clear', lang)}</button>}
          {canConfirm && <button data-agx-write type="button" onClick={confirm} disabled={nothing} style={dialogButtonStyle('primary', isMobile, nothing)}>{t('confirm', lang)}</button>}
        </DialogActions>
      </div>
    </Shell>
  )
}
