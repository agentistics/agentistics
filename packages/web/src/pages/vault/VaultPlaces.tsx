/**
 * COFRE.M3 — the organization and workspace places on the EXISTING `/vault` page (§14 "Como Organização e Workspace
 * entram", owner: no new screen). The same row (`VaultRow`), the same pills, the same ⋯ menu and the same dialog
 * shells (`Sheet`, `ConfirmModal`) the personal list uses; only what a remote row MAY do differs:
 *   - always "só uso": no view, copy, versions, trash or import (v1) — those controls do not exist for these rows;
 *   - what the person's role cannot do is shown with its reason, read from the Cloud's answer (`remoteOffers`);
 *   - "Trocar agora" sits above the list, in the pending-encryption notice's place and shape.
 * With no Cloud login (`places.state === 'none'`) NOTHING here renders: the page is exactly as before.
 */
import { useCallback, useEffect, useState } from 'react'
import { Building2, ExternalLink, FolderKanban, KeyRound, Lock, Plus, Replace, Send, Trash2 } from 'lucide-react'
import { BandOverflowMenu, type BandOverflowEntry } from '../../components/sessions/bandControls'
import { Field, inputStyle } from '../../components/sessions/formBits'
import { Checkbox, ConfirmModal, DialogActions, Select, dialogButtonStyle } from '../settings/primitives'
import { Err } from '../../components/dialogStyles'
import { pt_, type PKey } from '../../lib/personalText'
import {
  NO_PLACES, REMOTE_KINDS, filterRemote, mayCreate, releasedTo, remoteOffers, vaultPlacesSource, withAccountStepUp,
  type PlaceAct, type PlaceFilter, type PlacesView, type RemoteAction, type RemoteKey, type RemoteKind, type RemotePlace, type RemoteWhyNot, type RotateItem, type VaultPlacesSource,
} from '../../lib/vaultPlaces'
import { Pill, Rows, Sheet, TextField, VaultRow, fieldInput, hotBtn, pageBtn } from './vaultUi'

type Lang = 'en' | 'pt'

/** The page's one read of the places. `none` until (and unless) the Cloud says otherwise. */
export function useVaultPlaces(given?: VaultPlacesSource) {
  // Resolved ONCE per mount: `machineSource()` builds a new object per call, and an unstable source would re-run
  // the load effect on every render.
  const [source] = useState<VaultPlacesSource>(() => given ?? vaultPlacesSource())
  const [view, setView] = useState<PlacesView>(NO_PLACES)
  const reload = useCallback(async () => { setView(await source.load().catch(() => NO_PLACES)) }, [source])
  useEffect(() => { void reload() }, [reload])
  return { view, reload, source }
}
export type VaultPlaces = ReturnType<typeof useVaultPlaces>

const placeKey = (p: 'personal' | RemotePlace): PKey => `place_${p}` as PKey
const kindLabel = (k: string, lang: Lang) => (k === 'model-api' ? pt_('kind_model_api', lang) : (REMOTE_KINDS as readonly string[]).includes(k) ? pt_(`kind_${k}` as PKey, lang) : k)
const whyText = (why: RemoteWhyNot, lang: Lang) => pt_(why === 'owner-only' ? 'remoteOwnerOnly' : why === 'not-yours' ? 'remoteNotYours' : why === 'role' ? 'remoteRoleNo' : 'remoteInCloud', lang)
const ACTION_LABEL: Record<RemoteAction, PKey> = { change: 'remoteChangeValue', delete: 'remoteDelete', release: 'remoteRelease' }

/** The place filter (Pessoal · Workspace · Organização), the FIRST filter of the list. Rendered only with places. */
export function PlaceFilterField({ lang, value, onChange, withPersonal = true }: { lang: Lang; value: PlaceFilter; onChange: (v: PlaceFilter) => void; withPersonal?: boolean }) {
  const t = (k: PKey) => pt_(k, lang)
  return (
    <Field label={t('f_place')}>
      <Select value={value} onChange={v => onChange(v as PlaceFilter)} options={[
        { value: 'all', label: t('allPlaces') },
        ...(withPersonal ? [{ value: 'personal', label: t('place_personal') }] : []),
        { value: 'ws', label: t('place_ws') }, { value: 'org', label: t('place_org') },
      ]} />
    </Field>
  )
}

/** The result of a Cloud write, said in words — and the Cloud's own page when that is where it is done. */
function actSentence(r: PlaceAct<unknown>, lang: Lang): string | null {
  if (r.ok) return null
  if (r.code === 'in_cloud') return pt_('remoteInCloud', lang)
  if (r.code === 'stepup_required') return pt_('remoteStepUp', lang)
  if (r.code === 'forbidden') return pt_('remoteRoleNo', lang)
  return pt_('remoteFailed', lang)
}
// A link click, not `window.open`: the delivery guard's inventory reads any `open(...)` call as a raw writer.
const openCloud = (url: string | null) => {
  if (!url) return
  const a = document.createElement('a')
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'
  a.click()
}

/** "Trocar agora" — above the list, in the pending notice's place. Absent when there is nothing (or nothing readable). */
export function RotateNotice({ lang, isMobile, places, onFlash }: { lang: Lang; isMobile: boolean; places: VaultPlaces; onFlash: (s: string) => void }) {
  const t = (k: PKey, v?: Record<string, string | number>) => pt_(k, lang, v)
  const [open, setOpen] = useState(false)
  const [dismissing, setDismissing] = useState<RotateItem | null>(null)
  const items = places.view.rotate ?? []
  if (items.length === 0) return null
  const who = (i: RotateItem) => i.deliveredTo.map(d => places.view.people[d.userId] ?? d.machineName ?? d.userId).filter(Boolean).join(', ')
  return (
    <div style={{ marginBottom: 12 }} data-vault-rotate>
      <VaultRow data="rotate" isMobile={isMobile} icon={<Replace size={16} />} title={`${t('rotateTitle')} · ${items.length}`} desc={t('rotateBody')}
        status={<Pill tone="bad" text={String(items.length)} />}>
        <button type="button" style={pageBtn(isMobile)} aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? t('close') : t('details')}</button>
      </VaultRow>
      {open && (
        <div style={{ marginTop: 7 }}>
          <Rows>
            {items.map(i => (
              <VaultRow key={i.id} data="rotate-item" isMobile={isMobile} icon={<KeyRound size={16} />} title={i.name}
                desc={`${t(placeKey(i.place))} · ${i.ref} · ${t('rotateWhy', { who: who(i), reason: i.deliveredTo[0]?.reason ?? '' })}`}>
                {i.canDismiss && <button type="button" style={pageBtn(isMobile)} onClick={() => setDismissing(i)}>{t('rotateDismiss')}</button>}
              </VaultRow>
            ))}
          </Rows>
        </div>
      )}
      {dismissing && <DismissSheet lang={lang} isMobile={isMobile} item={dismissing} places={places} onClose={() => setDismissing(null)} onFlash={onFlash} />}
    </div>
  )
}

function DismissSheet({ lang, isMobile, item, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; item: RotateItem; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (k: PKey) => pt_(k, lang)
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const r = await withAccountStepUp(places.source, () => places.source.dismissRotate(item.id, reason.trim()))
    setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    onClose(); onFlash(t('rotateDismiss')); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={`${t('rotateDismiss')} · ${item.name}`} onClose={onClose}
      footer={<DialogActions>
        <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button type="button" disabled={busy || reason.trim().length === 0} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, busy || reason.trim().length === 0)}>{t('rotateDismiss')}</button>
      </DialogActions>}>
      <TextField lang={lang} label={t('rotateReason')} value={reason} onChange={setReason} maxLength={200} autoFocus />
      {err && <Err text={err} />}
    </Sheet>
  )
}

/** One organization or workspace key: always "só uso"; the ⋯ holds what the role allows, and says why not. */
export function RemoteKeyRow({ k, lang, isMobile, places, onAct }: {
  k: RemoteKey; lang: Lang; isMobile: boolean; places: VaultPlaces; onAct: (a: RemoteAction | 'in-cloud', k: RemoteKey) => void
}) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const via = k.via.map(v => (v.type === 'group' ? v.name : t('place_org'))).join(', ')
  const desc = [t(placeKey(k.place)), k.ref, kindLabel(k.kind, lang),
    k.place === 'org' && via ? t('remoteVia', { via }) : '',
    k.expiresAt ? t('remoteUntil', { date: new Date(k.expiresAt).toLocaleDateString(lang === 'pt' ? 'pt-BR' : 'en-US') }) : '',
  ].filter(Boolean).join(' · ')
  const offers = remoteOffers(k, places.view.can, places.view.source)
  const entries: BandOverflowEntry[] = []
  if (offers.every(o => o.why === 'in-cloud')) {
    if (places.view.cloudUrl) entries.push({ id: 'cloud', label: t('remoteOpenCloud'), icon: <ExternalLink size={14} />, onSelect: () => onAct('in-cloud', k) })
  } else {
    for (const o of offers) {
      entries.push(o.enabled
        ? { id: o.action, label: t(ACTION_LABEL[o.action]), icon: o.action === 'delete' ? <Trash2 size={14} /> : o.action === 'release' ? <Send size={14} /> : <Replace size={14} />, onSelect: () => onAct(o.action, k) }
        : { id: `${o.action}-no`, label: `${t(ACTION_LABEL[o.action])} · ${whyText(o.why!, lang)}`, icon: <Lock size={14} />, onSelect: () => onAct('in-cloud', { ...k, name: whyText(o.why!, lang) }) })
    }
  }
  return (
    <VaultRow data={`remote-${k.place}`} stackActions isMobile={isMobile} icon={k.place === 'org' ? <Building2 size={16} /> : <FolderKanban size={16} />}
      title={k.name} desc={desc} status={<Pill tone="off" text={t('useOnly')} />}>
      {entries.length > 0 && <BandOverflowMenu label={t('moreActions')} entries={entries} isMobile={isMobile} />}
    </VaultRow>
  )
}

/** The remote rows a filter keeps, plus the dialogs their actions open. */
export function RemoteRows({ lang, isMobile, places, filter, onFlash }: {
  lang: Lang; isMobile: boolean; places: VaultPlaces; filter: { place: PlaceFilter; q: string; kind: string }; onFlash: (s: string) => void
}) {
  const [acting, setActing] = useState<{ a: RemoteAction; k: RemoteKey } | null>(null)
  const rows = filterRemote(places.view.keys, filter)
  const onAct = (a: RemoteAction | 'in-cloud', k: RemoteKey) => {
    if (a === 'in-cloud') { if (places.view.source === 'machine') openCloud(places.view.cloudUrl); else onFlash(k.name); return }
    setActing({ a, k })
  }
  return (
    <>
      {rows.map(k => <RemoteKeyRow key={`${k.place}-${k.id}`} k={k} lang={lang} isMobile={isMobile} places={places} onAct={onAct} />)}
      {acting?.a === 'release' && <ReleaseSheet lang={lang} isMobile={isMobile} k={acting.k} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
      {acting?.a === 'change' && <ValueSheet lang={lang} isMobile={isMobile} k={acting.k} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
      {acting?.a === 'delete' && <DeleteRemote lang={lang} k={acting.k} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
    </>
  )
}

/** §5: release a key to one or more workspaces, with an optional validity. Only what is ticked is sent. */
function ReleaseSheet({ lang, isMobile, k, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; k: RemoteKey; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const already = new Set(releasedTo(places.view.org, k.id))
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [until, setUntil] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const expiresAt = until ? new Date(`${until}T23:59:59`).toISOString() : null
    const r = await withAccountStepUp(places.source, () => places.source.release({ subject: { type: 'key', id: k.id }, workspaceIds: [...pick], expiresAt }))
    setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    onClose(); onFlash(t('releaseDo', { n: pick.size })); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('releaseTitle', { name: k.name })} onClose={onClose}
      footer={<DialogActions>
        <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button type="button" data-vault-release-do disabled={busy || pick.size === 0} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, busy || pick.size === 0)}>{t('releaseDo', { n: pick.size })}</button>
      </DialogActions>}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 12 }}>{t('releaseBody')}</div>
      {(places.view.org?.workspaces ?? []).map(w => (
        <div key={w.id} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: isMobile ? 44 : 32 }}>
          <Checkbox checked={already.has(w.id) || pick.has(w.id)} disabled={already.has(w.id)} label={`${w.name} · ${t('releasePeople', { n: w.people })}`}
            onChange={v => setPick(cur => { const n = new Set(cur); if (v) n.add(w.id); else n.delete(w.id); return n })} />
        </div>
      ))}
      <div style={{ marginTop: 12 }}>
        <Field label={t('releaseUntil')}>
          <input type="date" value={until} onChange={e => setUntil(e.target.value)} aria-label={t('releaseUntil')}
            style={{ ...fieldInput, minHeight: isMobile ? 44 : undefined }} />
        </Field>
      </div>
      {err && <Err text={err} />}
    </Sheet>
  )
}

/** Change a key's value (compare-and-set on the version the list showed). The value goes to the Cloud and is never read back. */
function ValueSheet({ lang, isMobile, k, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; k: RemoteKey; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const r = await withAccountStepUp(places.source, () => places.source.changeValue(k, value))
    setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    setValue(''); onClose(); onFlash(t('remoteChangeValue')); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('changeValueTitle', { name: k.name })} onClose={() => { setValue(''); onClose() }}
      footer={<DialogActions>
        <button type="button" onClick={() => { setValue(''); onClose() }} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button type="button" disabled={busy || !value} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, busy || !value)}>{t('remoteChangeValue')}</button>
      </DialogActions>}>
      <TextField lang={lang} label={t('field_value')} value={value} onChange={setValue} secret autoFocus autoComplete="off" placeholder={t('valuePh')} />
      <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{t('createRemoteNote')}</div>
      {err && <Err text={err} />}
    </Sheet>
  )
}

function DeleteRemote({ lang, k, places, onClose, onFlash }: { lang: Lang; k: RemoteKey; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  return (
    <ConfirmModal open title={t('remoteDelete')} message={t('deleteRemoteMsg', { name: k.name })} confirmLabel={t('remoteDelete')} cancelLabel={t('cancel')}
      onCancel={onClose} onConfirm={() => {
        void withAccountStepUp(places.source, () => places.source.deleteKey(k)).then(r => {
          onClose(); onFlash(actSentence(r, lang) ?? t('remoteDelete')); if (r.ok) void places.reload()
        })
      }} />
  )
}

/** A new key in the organization or the workspace (always use only). Offered only where the Cloud said yes. */
export function CreateRemoteSheet({ lang, isMobile, place, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; place: RemotePlace; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<RemoteKind>('api-key')
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ready = name.trim().length > 0 && value.length > 0 && !busy
  const go = async () => {
    setBusy(true)
    const r = await withAccountStepUp(places.source, () => places.source.createKey(place, { name: name.trim(), kind, value }))
    setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    setValue(''); onClose(); onFlash(t('remoteNewKey')); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('createRemoteTitle', { place: t(placeKey(place)) })} onClose={onClose}
      footer={<DialogActions>
        <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button type="button" disabled={!ready} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, !ready)}>{t('save')}</button>
      </DialogActions>}>
      <TextField lang={lang} label={t('f_name')} value={name} onChange={setName} autoFocus maxLength={120} placeholder={t('namePh')} />
      <div style={{ marginBottom: 14 }}>
        <Field label={t('f_kind')}>
          <Select value={kind} onChange={v => setKind(v as RemoteKind)} options={REMOTE_KINDS.map(k => ({ value: k, label: kindLabel(k, lang) }))} />
        </Field>
      </div>
      <TextField lang={lang} label={t('field_value')} value={value} onChange={setValue} secret autoComplete="off" placeholder={t('valuePh')} />
      <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{t('createRemoteNote')}</div>
      {err && <Err text={err} />}
    </Sheet>
  )
}

/** The "New key here" button for the filtered place; disabled with the Cloud's reason, or "in the Cloud". */
export function NewRemoteButton({ lang, isMobile, place, places, onFlash, grow }: { lang: Lang; isMobile: boolean; place: RemotePlace; places: VaultPlaces; onFlash: (s: string) => void; grow?: React.CSSProperties }) {
  const t = (key: PKey) => pt_(key, lang)
  const [open, setOpen] = useState(false)
  const o = mayCreate(place, places.view.can, places.view.source)
  const title = o.why ? whyText(o.why, lang) : undefined
  const onClick = () => {
    if (o.enabled) { setOpen(true); return }
    if (o.why === 'in-cloud' && places.view.cloudUrl) { openCloud(places.view.cloudUrl); return }
    onFlash(title ?? '')
  }
  return (
    <>
      <button type="button" data-vault-new-remote={place} style={{ ...(o.enabled ? hotBtn(isMobile) : pageBtn(isMobile)), ...grow }} title={title} onClick={onClick}>
        {o.why === 'in-cloud' ? <ExternalLink size={14} /> : o.enabled ? <Plus size={14} /> : <Lock size={14} />} {t('remoteNewKey')}
      </button>
      {open && <CreateRemoteSheet lang={lang} isMobile={isMobile} place={place} places={places} onClose={() => setOpen(false)} onFlash={onFlash} />}
    </>
  )
}

/**
 * The page while the PERSONAL vault is locked (r3): the safe stays as it is above this, and the organization and
 * workspace keys — which do not need it — are listed below it, with their own filter and "Trocar agora".
 */
export function LockedPlaces({ lang, isMobile, places, onFlash }: { lang: Lang; isMobile: boolean; places: VaultPlaces; onFlash: (s: string) => void }) {
  const t = (k: PKey) => pt_(k, lang)
  const [place, setPlace] = useState<PlaceFilter>('all')
  const [q, setQ] = useState('')
  if (places.view.state === 'none') return null
  const rows = filterRemote(places.view.keys, { place, q, kind: 'all' })
  return (
    <section data-vault-locked-places style={{ margin: '22px auto 0', maxWidth: 760 }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 10 }}>{t('remoteLockedPersonal')}</div>
      {places.view.state === 'unavailable' ? <Err text={places.view.sentence ?? t('remoteUnavailable')} /> : (
        <>
          <RotateNotice lang={lang} isMobile={isMobile} places={places} onFlash={onFlash} />
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '180px minmax(0, 1fr)', gap: 8, marginBottom: 12 }}>
            <PlaceFilterField lang={lang} value={place} onChange={setPlace} withPersonal={false} />
            <Field label={t('f_search')}>
              <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('searchShort')} aria-label={t('search')}
                style={{ ...inputStyle, minHeight: isMobile ? 44 : undefined }} />
            </Field>
          </div>
          {rows.length === 0 ? <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '12px 0' }}>{t('remoteNone')}</div>
            : <Rows><RemoteRows lang={lang} isMobile={isMobile} places={places} filter={{ place, q, kind: 'all' }} onFlash={onFlash} /></Rows>}
        </>
      )}
    </section>
  )
}
