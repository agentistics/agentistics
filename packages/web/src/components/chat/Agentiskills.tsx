/**
 * Agentiskills.tsx — J.7 P1 UI, built to the APPROVED mockup v3 (agentistics-maestro
 * `docs/prototypes/agentiskills-picker.html`, 28/11):
 *   - `AgentiskillsButton`  the logo in the composer toolbar, right of the clipboard (disabled on a community build)
 *   - `AgentiskillsModal`   the glass picker: head, a 2-column grid of cards, the sticky footer [Cancelar] [Adicionar (n)]
 *   - `AgentiskillChips`    the chips row above the attachments row (logo + title + x; click → the card in a popover);
 *                           `readOnly` draws the same chips on a SENT bubble
 *   - `PackSuggestionCard`  0.2 §B — the card an assistant turn asked for: [Ver detalhes] [Agora não] [Usar]
 *   - `PackRunPill`         0.2 §C — "<title> · em execução · <stage> (n/m)" while active; delivery stays in the transcript
 *   - `PackBadge`           the small logo on a session row (sidebar, Live)
 * Everything shown is PUBLIC catalog metadata (`lib/agentiskills.ts`). Keyboard: tab through cards, space/enter
 * toggles, Esc closes the modal and any popover. Reduced motion is honoured in `agentiskills.css`.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { brandAsset } from '../../lib/brand'
import {
  addDisabled, addLabel, byLine, pillParts, selectionSummary, skillText, toggleDraft,
  type PackActive, type PackCard, type PackCatalogState, type PackSuggestion, type SkillLang,
} from '../../lib/agentiskills'
import './agentiskills.css'
import { lineStatusWord, type LineStatusKind } from '../../lib/lineStatus'

const MARK = () => brandAsset('/minimalistLogo.png')

const Ext = () => (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ opacity: .7 }}><path d="M7 17 17 7M8 7h9v9" /></svg>
)
const XIcon = ({ size = 12 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
)
const KIND_ICON: Record<'site' | 'video' | 'image', ReactNode> = {
  site: <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20" /></svg>,
  video: <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m5 3 14 9-14 9z" /></svg>,
  image: <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M21 16V8l-9-5-9 5v8l9 5zM3.3 7 12 12l8.7-5M12 22V12" /></svg>,
}

/** The card's media: the first proof decides the art and the tag (site / video / 3D); a real thumb when there is one. */
function PackMedia({ card, lang }: { card: PackCard; lang: SkillLang }) {
  const kind = card.proofs[0]?.kind ?? 'site'
  const thumb = card.proofs.find(p => p.thumb)?.thumb
  const art = kind === 'video' ? 'video' : kind === 'image' ? 'd3' : 'site'
  return (
    <div className="ags-media">
      <div className={`ags-art ${thumb ? '' : art}`} style={thumb ? { backgroundImage: `url("${thumb.replace(/"/g, '%22')}")` } : undefined} />
      <span className="ags-tag">{KIND_ICON[kind]}{skillText(lang, kind === 'video' ? 'agentiskills.kind.video' : kind === 'image' ? 'agentiskills.kind.image' : 'agentiskills.kind.site')}</span>
      <span className="ags-check" aria-hidden>
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5 10 17 19 7" /></svg>
      </span>
    </div>
  )
}

/** Title, one line, what the agent can do, the proofs — the same body in the grid, the chip popover and the details. */
export function PackCardBody({ card, lang }: { card: PackCard; lang: SkillLang }) {
  return (
    <>
      <PackMedia card={card} lang={lang} />
      <div className="ags-body">
        <h3>{card.title}</h3>
        {card.oneLiner && <p className="one">{card.oneLiner}</p>}
        {card.canDo.length > 0 && (
          <ul className="ags-can" aria-label={skillText(lang, 'agentiskills.canDo')}>
            {card.canDo.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        )}
        {card.proofs.length > 0 && (
          <div className="ags-proofs">
            <span className="lbl">{skillText(lang, 'agentiskills.proofs')}</span>
            {card.proofs.map((p, i) => p.url
              ? <a key={i} className="ags-proof" href={p.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>{p.label}<Ext /></a>
              : <span key={i} className="ags-proof soon">{p.label} <span className="soon-tag">· {skillText(lang, 'agentiskills.proofSoon')}</span></span>)}
          </div>
        )}
      </div>
    </>
  )
}

export function AgentiskillsButton({ lang, count, state, disabled, onOpen }: {
  lang: SkillLang; count: number; state: PackCatalogState; disabled?: boolean; onOpen: () => void
}) {
  const community = state === 'community'
  const label = community ? skillText(lang, 'agentiskills.community') : skillText(lang, 'agentiskills.tooltip')
  return (
    <span className="ags-root" style={{ display: 'contents' }}>
      <button
        type="button"
        className={`ags-ico${count > 0 ? ' on' : ''}`}
        data-agentiskills-button
        aria-label={community ? label : skillText(lang, 'agentiskills.name')}
        aria-haspopup="dialog"
        title={label}
        disabled={community || disabled}
        onClick={onOpen}
      >
        <img src={MARK()} alt="" />
        {count > 0 && <span className="n" aria-hidden>{count}</span>}
      </button>
    </span>
  )
}

/** What Tab may land on inside the modal, in DOM order (disabled controls and `tabindex="-1"` excluded). */
function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
  )).filter(el => !el.closest('[inert],[hidden]'))
}

export function AgentiskillsModal({ lang, state, packs, chosen, onCancel, onConfirm }: {
  lang: SkillLang; state: PackCatalogState; packs: PackCard[]; chosen: string[]
  onCancel: () => void; onConfirm: (ids: string[]) => void
}) {
  const [draft, setDraft] = useState<string[]>(chosen)
  const gridRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  useEffect(() => {
    const t = setTimeout(() => ((gridRef.current?.querySelector('[data-pack-card]') as HTMLElement | null) ?? closeRef.current)?.focus(), 60)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); cancelRef.current(); return }
      // aria-modal is a promise: Tab and Shift+Tab cycle INSIDE the dialog, never onto the page behind it
      if (e.key === 'Tab' && scrimRef.current) {
        const targets = focusablesIn(scrimRef.current)
        if (!targets.length) { e.preventDefault(); return }
        const first = targets[0], last = targets[targets.length - 1]
        const at = document.activeElement
        const inside = at instanceof Node && scrimRef.current.contains(at)
        if (!inside || (e.shiftKey && at === first) || (!e.shiftKey && at === last)) {
          e.preventDefault(); (e.shiftKey ? last : first)?.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    const back = opener.current
    return () => { clearTimeout(t); document.removeEventListener('keydown', onKey, true); (back as HTMLElement | null)?.focus?.() }
  }, [])
  const n = draft.length
  const note = state === 'ready' ? null
    : state === 'loading' ? skillText(lang, 'agentiskills.loading')
    : state === 'community' ? skillText(lang, 'agentiskills.communityBody')
    : state === 'empty' ? skillText(lang, 'agentiskills.empty')
    : skillText(lang, 'agentiskills.offline')
  return createPortal(
    <div ref={scrimRef} className="ags-root ags-scrim" role="dialog" aria-modal="true" aria-labelledby="ags-title" data-agentiskills-modal
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div className="ags-frame">
        <div className="ags-halo" />
        <div className="ags-glass">
          <div className="ags-head">
            <div className="ags-seal"><img src={MARK()} alt="" /></div>
            <div>
              <div className="ags-eyebrow">{skillText(lang, 'agentiskills.eyebrow')}</div>
              <h2 className="ags-title" id="ags-title">{skillText(lang, 'agentiskills.name')}</h2>
              <p className="ags-lede">{skillText(lang, 'agentiskills.lede')}</p>
            </div>
            <button ref={closeRef} type="button" className="ags-close" aria-label={skillText(lang, 'agentiskills.close')} onClick={onCancel}><XIcon size={16} /></button>
          </div>
          {note
            ? <div className="ags-note" role="status">{note}</div>
            : (
              <div className="ags-grid" ref={gridRef}>
                {packs.map(card => {
                  const sel = draft.includes(card.id)
                  return (
                    <div
                      key={card.id}
                      data-pack-card={card.id}
                      className={`ags-card${sel ? ' sel' : ''}`}
                      role="checkbox"
                      aria-checked={sel}
                      aria-label={card.title}
                      tabIndex={0}
                      onClick={e => { if ((e.target as HTMLElement).closest('a')) return; setDraft(d => toggleDraft(d, card.id)) }}
                      onKeyDown={e => {
                        if ((e.key === ' ' || e.key === 'Enter') && e.target === e.currentTarget) { e.preventDefault(); setDraft(d => toggleDraft(d, card.id)) }
                      }}
                    >
                      <PackCardBody card={card} lang={lang} />
                    </div>
                  )
                })}
              </div>
            )}
          <div className="ags-foot">
            <span className="sum" aria-live="polite">{n ? <><b>{n}</b>{selectionSummary(n, lang).slice(String(n).length)}</> : selectionSummary(0, lang)}</span>
            <span className="sp" />
            <button type="button" className="ags-btn" onClick={onCancel}>{skillText(lang, 'agentiskills.cancel')}</button>
            <button type="button" className="ags-btn ok" data-agentiskills-ok disabled={note !== null || addDisabled(n, chosen.length)} onClick={() => onConfirm(draft)}>{addLabel(n, lang)}</button>
          </div>
        </div>
        <div className="ags-ring" />
      </div>
    </div>,
    document.body,
  )
}

/** A card in a floating popover, anchored above (chips) or below (details, pill) a rect; Esc / outside click closes. */
export function PackPopover({ card, lang, anchor, place, onClose, active }: {
  card: PackCard; lang: SkillLang; anchor: DOMRect; place: 'above' | 'below'; onClose: () => void; active?: PackActive
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<CSSProperties>({ left: Math.max(12, anchor.left), top: anchor.bottom + 10, visibility: 'hidden' })
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0
    const left = Math.max(12, Math.min(anchor.left, window.innerWidth - 336))
    const top = place === 'above' ? Math.max(12, anchor.top - h - 10) : Math.max(12, Math.min(window.innerHeight - h - 12, anchor.bottom + 10))
    setPos({ left, top })
  }, [anchor, place])
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current() }
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) closeRef.current() }
    document.addEventListener('keydown', onKey)
    const t = setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    return () => { clearTimeout(t); document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [])
  // only the stages actually reported are lit — a pack closed by its session ending did not reach every stage
  const reached = active?.stage ? (active.index ?? 0) : 0
  const cur = active && !active.done ? reached : reached + 0.5
  return createPortal(
    <div className="ags-root ags-popover" ref={ref} role="dialog" aria-label={card.title} style={pos} data-agentiskills-popover>
      <div className="ags-card flat"><PackCardBody card={card} lang={lang} /></div>
      {active && card.stages.length > 0 && (
        <ol className="ags-stages">
          {card.stages.map((s, i) => <li key={s} className={i + 1 < cur ? 'on' : i + 1 === cur ? 'cur' : ''}>{s}</li>)}
        </ol>
      )}
    </div>,
    document.body,
  )
}

export function AgentiskillChips({ ids, packs, lang, onRemove, readOnly }: {
  ids: readonly string[]; packs: readonly PackCard[]; lang: SkillLang; onRemove?: (id: string) => void; readOnly?: boolean
}) {
  const [open, setOpen] = useState<{ id: string; rect: DOMRect } | null>(null)
  if (ids.length === 0) return null
  const cardOf = (id: string) => packs.find(p => p.id === id)
  const openCard = open ? cardOf(open.id) : undefined
  return (
    <div className="ags-root ags-chips" data-agentiskill-chips={readOnly ? 'sent' : 'draft'} aria-label={skillText(lang, 'agentiskills.attached')} role="group">
      {ids.map(id => {
        const title = cardOf(id)?.title ?? id
        return (
          <span
            key={id}
            className={`ags-chip${readOnly ? ' ro' : ''}`}
            data-agentiskill-chip={id}
            role="button"
            tabIndex={0}
            title={title}
            onClick={e => { if ((e.target as HTMLElement).closest('[data-chip-x]')) return; if (cardOf(id)) setOpen({ id, rect: e.currentTarget.getBoundingClientRect() }) }}
            onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && cardOf(id)) { e.preventDefault(); setOpen({ id, rect: e.currentTarget.getBoundingClientRect() }) } }}
          >
            <span className="ags-m"><img src={MARK()} alt="" /></span>
            <span className="lbl">{title}</span>
            {!readOnly && onRemove && (
              <button type="button" className="ags-x" data-chip-x aria-label={skillText(lang, 'agentiskills.remove', { title })} onClick={() => { setOpen(null); onRemove(id) }}><XIcon /></button>
            )}
          </span>
        )
      })}
      {open && openCard && <PackPopover card={openCard} lang={lang} anchor={open.rect} place={readOnly ? 'below' : 'above'} onClose={() => setOpen(null)} />}
    </div>
  )
}

export function PackSuggestionCard({ suggestion, lang, disabled, onAnswer }: {
  suggestion: PackSuggestion; lang: SkillLang; disabled?: boolean; onAnswer: (accepted: boolean) => void
}) {
  const [details, setDetails] = useState<DOMRect | null>(null)
  const [sent, setSent] = useState<'accepted' | 'declined' | null>(null)
  const answer = suggestion.answer ?? sent
  const card = suggestion.card
  const title = card?.title ?? suggestion.packId
  return (
    <div className={`ags-root ags-suggest${answer ? ' done' : ''}`} data-pack-suggestion={suggestion.packId}>
      <div className="ags-ring" />
      <div className="in">
        <div className="ags-seal"><img src={MARK()} alt="" /></div>
        <div style={{ minWidth: 0 }}>
          <div className="t"><small>{skillText(lang, 'agentiskills.suggested')}</small>{title}</div>
          {suggestion.reason && <div className="why">{suggestion.reason}</div>}
        </div>
        {answer
          ? <div className="res" role="status">{skillText(lang, answer === 'accepted' ? 'agentiskills.using' : 'agentiskills.skipped')}</div>
          : (
            <div className="acts">
              {card && <button type="button" className="ags-btn" onClick={e => setDetails(e.currentTarget.getBoundingClientRect())}>{skillText(lang, 'agentiskills.details')}</button>}
              <button type="button" className="ags-btn" disabled={disabled} onClick={() => { setSent('declined'); onAnswer(false) }}>{skillText(lang, 'agentiskills.notNow')}</button>
              <button type="button" className="ags-btn ok" disabled={disabled} onClick={() => { setSent('accepted'); onAnswer(true) }}>{skillText(lang, 'agentiskills.use')}</button>
            </div>
          )}
      </div>
      {details && card && <PackPopover card={card} lang={lang} anchor={details} place="below" onClose={() => setDetails(null)} />}
    </div>
  )
}

export function PackRunPill({ active, card, lang, liveState }: { active: PackActive; card?: PackCard; lang: SkillLang; liveState: LineStatusKind }) {
  const [open, setOpen] = useState<DOMRect | null>(null)
  // A pack's last reported stage survives the turn; only the session can say it is still working.
  const running = !active.done && ['writing', 'cmd', 'task', 'queue', 'workers'].includes(liveState)
  // the elapsed time is the only thing that moves while no stage is reported: re-render it every 30 s
  const [now, setNow] = useState(() => Date.now())
  const ticking = running && !active.stage && !!active.since
  useEffect(() => {
    if (!ticking) return
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [ticking])
  // Completion is durable pack data, not a dismiss timer or local UI state. Keep the delivery in
  // its original transcript turn rather than following later work with a completed progress bar.
  if (active.done) return null
  const p = pillParts(active, lang, now)
  const status = active.done || running ? p.status
    : lineStatusWord(liveState === 'idle' || liveState === 'approval' ? 'you' : liveState, lang === 'pt')
  return (
    <div className="ags-root ags-run-wrap" data-pack-running={active.packId}>
      <button type="button" className={`ags-run${active.done ? ' fin' : running ? '' : ' waiting'}`} aria-live="polite"
        onClick={e => { if (card) setOpen(e.currentTarget.getBoundingClientRect()) }}>
        {running && <span className="ags-ring" />}
        <span className="in">
          <span className="ags-m"><img src={MARK()} alt="" /></span>
          <span className="txt"><b>{p.title}</b> · {status}{p.stage && (active.stage || running || active.done) && <> · <span className="st">{p.stage}</span></>}</span>
          {p.dots.length > 0 && <span className="ags-dots" aria-hidden>{p.dots.map((d, i) => <i key={i} className={d} />)}</span>}
        </span>
      </button>
      <div className="ags-who">{byLine(active.by, lang)}</div>
      {open && card && <PackPopover card={card} lang={lang} anchor={open} place="below" onClose={() => setOpen(null)} active={active} />}
    </div>
  )
}

export function PackBadge({ packs, lang }: { packs: { packId: string; title: string; done: boolean }[]; lang: SkillLang }) {
  if (packs.length === 0) return null
  const running = packs.filter(p => !p.done)
  const shown = running.length ? running : packs
  const label = skillText(lang, 'agentiskills.badge', { titles: shown.map(p => p.title).join(', ') })
  return (
    <span className={`ags-root ags-badge${running.length ? '' : ' done'}`} role="img" aria-label={label} title={label} data-pack-badge>
      <img src={MARK()} alt="" />
    </span>
  )
}
