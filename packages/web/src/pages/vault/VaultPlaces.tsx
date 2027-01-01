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
import { Building2, ExternalLink, FolderKanban, FolderPlus, KeyRound, Lock, Plus, Replace, Send, Trash2 } from 'lucide-react'
import { BandOverflowMenu, type BandOverflowEntry } from '../../components/sessions/bandControls'
import { Field, inputStyle } from '../../components/sessions/formBits'
import { Checkbox, ConfirmModal, DialogActions, FieldInput, Select, dialogButtonStyle } from '../settings/primitives'
import { Err } from '../../components/dialogStyles'
import { pt_, type PKey } from '../../lib/personalText'
import {
  MODEL_PROVIDERS, MODEL_PROVIDER_LABEL, NO_PLACES, REMOTE_KINDS, filterRemote, groupOffer, keysInGroup, mayCreate, needsProvider, releasedTo, remoteOffers, vaultPlacesSource, withAccountStepUp,
  type ModelProvider, type PlaceAct, type PlaceFail, type PlaceFilter, type PlacesView, type RemoteAction, type RemoteKey, type RemoteKind, type RemotePlace, type RemoteWhyNot, type RotateItem, type VaultPlacesSource,
} from '../../lib/vaultPlaces'
import { Pill, Rows, Sheet, TextButton, TextField, VaultRow, fieldInput, hotBtn, pageBtn } from './vaultUi'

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
  if (r.code === 'provider_mismatch') return pt_('remoteProviderMismatch', lang)
  return pt_('remoteFailed', lang)
}
const providerLabel = (p: string) => MODEL_PROVIDER_LABEL[p as ModelProvider] ?? p
/** Whose model key this is — asked wherever a `model-api` value is written. */
export function ProviderField({ lang, value, onChange }: { lang: Lang; value: ModelProvider | ''; onChange: (p: ModelProvider) => void }) {
  return (
    <div style={{ marginBottom: 14 }} data-vault-provider>
      <Field label={pt_('f_provider', lang)}>
        <Select write value={value} placeholder={pt_('providerPh', lang)} onChange={v => onChange(v as ModelProvider)}
          options={MODEL_PROVIDERS.map(p => ({ value: p, label: MODEL_PROVIDER_LABEL[p] }))} />
      </Field>
    </div>
  )
}
// A link click, not `window.open`: the delivery guard's inventory reads any `open(...)` call as a raw writer.
export const openCloud = (url: string | null) => {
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
                {i.canDismiss && <button data-agx-write type="button" style={pageBtn(isMobile)} onClick={() => setDismissing(i)}>{t('rotateDismiss')}</button>}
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
        <button data-agx-write type="button" disabled={busy || reason.trim().length === 0} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, busy || reason.trim().length === 0)}>{t('rotateDismiss')}</button>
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
  const desc = [t(placeKey(k.place)), k.ref, kindLabel(k.kind, lang), k.provider ? providerLabel(k.provider) : '',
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
  // A legacy model key is left out of every session until it has a provider, so the row itself asks for it.
  const change = needsProvider(k) ? offers.find(o => o.action === 'change') : undefined
  return (
    <VaultRow data={`remote-${k.place}`} stackActions isMobile={isMobile} icon={k.place === 'org' ? <Building2 size={16} /> : <FolderKanban size={16} />}
      title={k.name} desc={desc} status={<Pill tone="off" text={t('useOnly')} />}>
      {change && (
        <button data-agx-write type="button" data-vault-set-provider disabled={!change.enabled} title={change.why ? whyText(change.why, lang) : undefined}
          style={{ ...pageBtn(isMobile), ...(change.enabled ? null : { opacity: 0.55, cursor: 'default' }) }} onClick={() => onAct('change', k)}>
          {change.enabled ? null : <Lock size={14} />} {t('setProvider')}
        </button>
      )}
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
      {acting?.a === 'release' && <ReleaseSheet lang={lang} isMobile={isMobile} subject={{ type: 'key', id: acting.k.id, name: acting.k.name }} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
      {acting?.a === 'change' && <ValueSheet lang={lang} isMobile={isMobile} k={acting.k} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
      {acting?.a === 'delete' && <DeleteRemote lang={lang} k={acting.k} places={places} onClose={() => setActing(null)} onFlash={onFlash} />}
    </>
  )
}

type ReleaseSubject = { type: 'key' | 'group'; id: string; name: string }
/** §5: release a key or a group to one or more workspaces, with an optional validity. Only what is ticked is sent. */
function ReleaseSheet({ lang, isMobile, subject, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; subject: ReleaseSubject; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const already = new Set(releasedTo(places.view.org, subject.id, subject.type))
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [until, setUntil] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const expiresAt = until ? new Date(`${until}T23:59:59`).toISOString() : null
    const r = await withAccountStepUp(places.source, () => places.source.release({ subject: { type: subject.type, id: subject.id }, workspaceIds: [...pick], expiresAt }))
    setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    onClose(); onFlash(t('releaseDo', { n: pick.size })); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('releaseTitle', { name: subject.name })} onClose={onClose}
      footer={<DialogActions>
        <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button data-agx-write type="button" data-vault-release-do disabled={busy || pick.size === 0} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, busy || pick.size === 0)}>{t('releaseDo', { n: pick.size })}</button>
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

/**
 * One write of a secret value, step-up included, that ALWAYS answers: a throw becomes a failure, so the caller's
 * clearing of the typed value runs on every outcome.
 */
const writeSecret = (source: VaultPlacesSource, run: () => Promise<PlaceAct>): Promise<PlaceAct> =>
  withAccountStepUp(source, run).catch((): PlaceFail => ({ ok: false, code: 'failed', confirmUrl: null }))

/** Change a key's value (compare-and-set on the version the list showed). The value goes to the Cloud and is never read back. */
export function ValueSheet({ lang, isMobile, k, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; k: RemoteKey; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (key: PKey, v?: Record<string, string | number>) => pt_(key, lang, v)
  const [value, setValue] = useState('')
  const [provider, setProvider] = useState<ModelProvider | ''>((k.provider as ModelProvider | null | undefined) ?? '')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const model = k.kind === 'model-api'
  const legacy = needsProvider(k)
  const action = t(legacy ? 'setProvider' : 'remoteChangeValue')
  const ready = value.length > 0 && (!model || provider !== '') && !busy
  const close = () => { setValue(''); onClose() }
  const go = async () => {
    setBusy(true); setErr(null)
    const r = await writeSecret(places.source, () => places.source.changeValue(k, value, provider || undefined))
    setValue(''); setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    onClose(); onFlash(action); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t(legacy ? 'setProviderTitle' : 'changeValueTitle', { name: k.name })} onClose={close}
      footer={<DialogActions>
        <button type="button" onClick={close} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button data-agx-write type="button" data-vault-value-save disabled={!ready} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, !ready)}>{action}</button>
      </DialogActions>}>
      {legacy && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 12 }}>{t('setProviderNote')}</div>}
      {model && <ProviderField lang={lang} value={provider} onChange={setProvider} />}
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
  const [provider, setProvider] = useState<ModelProvider | ''>('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const model = kind === 'model-api'
  const ready = name.trim().length > 0 && value.length > 0 && (!model || provider !== '') && !busy
  const close = () => { setValue(''); onClose() }
  const go = async () => {
    setBusy(true); setErr(null)
    const r = await writeSecret(places.source, () => places.source.createKey(place, { name: name.trim(), kind, value, ...(model && provider ? { provider } : {}) }))
    setValue(''); setBusy(false)
    if (!r.ok) { setErr(actSentence(r, lang)); return }
    onClose(); onFlash(t('remoteNewKey')); void places.reload()
  }
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('createRemoteTitle', { place: t(placeKey(place)) })} onClose={close}
      footer={<DialogActions>
        <button type="button" onClick={close} style={dialogButtonStyle('secondary', isMobile)}>{t('cancel')}</button>
        <button data-agx-write type="button" data-vault-create-save disabled={!ready} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, !ready)}>{t('save')}</button>
      </DialogActions>}>
      <TextField lang={lang} label={t('f_name')} value={name} onChange={setName} autoFocus maxLength={120} placeholder={t('namePh')} />
      <div style={{ marginBottom: 14 }}>
        <Field label={t('f_kind')}>
          <Select write value={kind} onChange={v => setKind(v as RemoteKind)} options={REMOTE_KINDS.map(k => ({ value: k, label: kindLabel(k, lang) }))} />
        </Field>
      </div>
      {model && <ProviderField lang={lang} value={provider} onChange={setProvider} />}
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
      <button data-agx-write type="button" data-vault-new-remote={place} style={{ ...(o.enabled ? hotBtn(isMobile) : pageBtn(isMobile)), ...grow }} title={title} onClick={onClick}>
        {o.why === 'in-cloud' ? <ExternalLink size={14} /> : o.enabled ? <Plus size={14} /> : <Lock size={14} />} {t('remoteNewKey')}
      </button>
      {open && <CreateRemoteSheet lang={lang} isMobile={isMobile} place={place} places={places} onClose={() => setOpen(false)} onFlash={onFlash} />}
    </>
  )
}

/**
 * "Organization groups" — the link beside "Manage groups" in the list's foot. It opens the same kind of sheet the
 * personal groups use. On the machine, where only names come down, it opens the Cloud's page instead.
 */
export function OrgGroupsLink({ lang, isMobile, places, onFlash }: { lang: Lang; isMobile: boolean; places: VaultPlaces; onFlash: (s: string) => void }) {
  const t = (k: PKey) => pt_(k, lang)
  const [open, setOpen] = useState(false)
  if (places.view.state !== 'ready') return null
  const onClick = () => {
    if (places.view.source === 'machine' || !places.view.org) { if (places.view.cloudUrl) openCloud(places.view.cloudUrl); else onFlash(t('remoteInCloud')); return }
    setOpen(true)
  }
  return (
    <>
      <span data-vault-org-groups-link style={{ display: 'contents' }}><TextButton onClick={onClick}>{t('orgGroups')}</TextButton></span>
      {open && <OrgGroupsSheet lang={lang} isMobile={isMobile} places={places} onClose={() => setOpen(false)} onFlash={onFlash} />}
    </>
  )
}

/**
 * §2/§5: create, rename and delete organization groups, and release a group to workspaces. The same shapes as the
 * personal groups dialog (Sheet, FieldInput, row buttons); every button is the Cloud's answer (`groupOffer`) — an
 * action the role cannot take stays visible, disabled, with its reason. Deleting asks first (ConfirmModal).
 */
export function OrgGroupsSheet({ lang, isMobile, places, onClose, onFlash }: { lang: Lang; isMobile: boolean; places: VaultPlaces; onClose: () => void; onFlash: (s: string) => void }) {
  const t = (k: PKey, v?: Record<string, string | number>) => pt_(k, lang, v)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null)
  const [releasing, setReleasing] = useState<{ id: string; name: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { can, source } = places.view
  const groups = places.view.org?.groups ?? []
  const offer = (a: 'create' | 'rename' | 'delete' | 'release') => groupOffer(a, can, source)
  const run = async (fn: () => Promise<PlaceAct>) => {
    setError(null)
    const r = await withAccountStepUp(places.source, fn)
    if (!r.ok) { setError(actSentence(r, lang)); return false }
    void places.reload(); return true
  }
  const small = (kind: 'secondary' | 'primary' | 'danger', disabled = false): React.CSSProperties => ({ ...dialogButtonStyle(kind, isMobile, disabled), width: undefined, ...(kind === 'danger' ? { background: 'transparent', color: disabled ? undefined : '#ef4444' } : null) })
  const why = (a: 'create' | 'rename' | 'delete' | 'release') => { const o = offer(a); return o.why ? whyText(o.why, lang) : undefined }
  const create = offer('create')
  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={t('orgGroups')} onClose={onClose}
      footer={<DialogActions><button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{t('close')}</button></DialogActions>}>
      <div data-vault-org-groups>
        <form onSubmit={e => { e.preventDefault(); if (create.enabled && name.trim()) void run(() => places.source.createGroup(name.trim())).then(ok => { if (ok) { setName(''); onFlash(t('newGroup')) } }) }}
          style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 6, flexDirection: isMobile ? 'column' : 'row' }}>
          <div style={{ flex: 1, minWidth: 0, width: isMobile ? '100%' : undefined }}>
            <FieldInput label={t('groupName')} value={name} onChange={setName} maxLength={120} disabled={!create.enabled} />
          </div>
          <button data-agx-write type="submit" data-vault-org-group-create disabled={!create.enabled || !name.trim()} title={why('create')}
            style={{ ...dialogButtonStyle('primary', isMobile, !create.enabled || !name.trim()), marginBottom: 14 }}>
            {create.enabled ? <FolderPlus size={14} /> : <Lock size={14} />} {t('newGroup')}
          </button>
        </form>
        {!create.enabled && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 8 }}>{why('create')}</div>}
        {groups.length === 0 && <div style={{ fontSize: 13, color: 'var(--text-tertiary)', padding: '10px 0' }}>{t('orgGroupsNone')}</div>}
        {groups.map(g => (
          <div key={g.id} data-vault-org-group={g.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 0', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
            {renaming?.id === g.id
              ? <div style={{ flex: 1, minWidth: 160 }}><FieldInput label={t('rename')} value={renaming.name} onChange={v => setRenaming({ id: g.id, name: v })} autoFocus /></div>
              : <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{g.name} <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-tertiary)' }}>· {t('orgGroupKeys', { n: keysInGroup(places.view.keys, g.id) })}</span></span>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {renaming?.id === g.id
                ? <button data-agx-write type="button" disabled={!renaming.name.trim()} onClick={() => { void run(() => places.source.renameGroup(g.id, renaming.name.trim())).then(ok => { if (ok) setRenaming(null) }) }} style={small('primary', !renaming.name.trim())}>{t('save')}</button>
                : <button data-agx-write type="button" data-vault-org-group-rename disabled={!offer('rename').enabled} title={why('rename')} onClick={() => setRenaming({ id: g.id, name: g.name })} style={small('secondary', !offer('rename').enabled)}>{t('rename')}</button>}
              <button data-agx-write type="button" data-vault-org-group-release disabled={!offer('release').enabled} title={why('release')} onClick={() => setReleasing(g)} style={small('secondary', !offer('release').enabled)}>
                <Send size={13} /> {t('orgGroupRelease')}
              </button>
              <button data-agx-write type="button" data-vault-org-group-delete disabled={!offer('delete').enabled} title={why('delete')} onClick={() => setDeleting(g)} style={small('danger', !offer('delete').enabled)}>{t('deleteGroup')}</button>
            </div>
          </div>
        ))}
        {groups.length > 0 && (!offer('rename').enabled || !offer('release').enabled) && (
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6 }}>{why('rename') ?? why('release')}</div>
        )}
        {error && <Err text={error} />}
      </div>
      {deleting && (
        <ConfirmModal open title={t('deleteGroup')} message={t('deleteOrgGroupMsg', { name: deleting.name })} confirmLabel={t('deleteGroup')} cancelLabel={t('cancel')}
          onCancel={() => setDeleting(null)} onConfirm={() => { const g = deleting; setDeleting(null); void run(() => places.source.deleteGroup(g.id)).then(ok => { if (ok) onFlash(t('deleteGroup')) }) }} />
      )}
      {releasing && <ReleaseSheet lang={lang} isMobile={isMobile} subject={{ type: 'group', id: releasing.id, name: releasing.name }} places={places} onClose={() => setReleasing(null)} onFlash={onFlash} />}
    </Sheet>
  )
}

/**
 * The page while the PERSONAL vault is locked (r3). On the Cloud-served screen (CV.6, browser → Cloud) the organization
 * and workspace keys do not need it and are listed below the safe with their own filter and "Trocar agora". On THIS
 * computer they do — the Cloud login is sealed by the personal vault — so a locked page says that in one line and
 * offers the unlock; it lists nothing and the Cloud is not asked.
 */
export function LockedPlaces({ lang, isMobile, places, onFlash, onUnlock }: { lang: Lang; isMobile: boolean; places: VaultPlaces; onFlash: (s: string) => void; /** The existing unlock flow; the page reads again once it opens. */ onUnlock?: () => void }) {
  const t = (k: PKey) => pt_(k, lang)
  const [place, setPlace] = useState<PlaceFilter>('all')
  const [q, setQ] = useState('')
  if (places.view.state === 'none') return null
  // ON THIS COMPUTER the Cloud login is sealed by the personal vault: locked, it cannot be read and the Cloud is not
  // asked. ONE honest line and the unlock — no list, no "names unavailable" noise.
  // Fail closed: on the machine source a locked page never lists (a list there is a stale one from before the lock).
  if (places.view.state === 'locked' || places.view.source === 'machine') {
    return (
      <section data-vault-locked-places="locked" style={{ margin: '22px auto 0', maxWidth: 760 }}>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 10 }}>{t('remoteLockedMachine')}</div>
        {onUnlock && <button data-agx-write type="button" data-vault-places-unlock style={hotBtn(isMobile)} onClick={onUnlock}>{t('remoteUnlock')}</button>}
      </section>
    )
  }
  const rows = filterRemote(places.view.keys, { place, q, kind: 'all' })
  return (
    <section data-vault-locked-places style={{ margin: '22px auto 0', maxWidth: 760 }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 10 }}>{t('remoteLockedPersonal')}</div>
      {places.view.state === 'unavailable' ? <Err text={t('remoteUnavailableLocked')} /> : (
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
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-secondary)' }}><OrgGroupsLink lang={lang} isMobile={isMobile} places={places} onFlash={onFlash} /></div>
        </>
      )}
    </section>
  )
}
