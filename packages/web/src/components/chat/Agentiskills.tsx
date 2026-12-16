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
import { useIsMobile } from '../../hooks/useIsMobile'
import {
  ALL_PACK_CATEGORIES, addDisabled, addLabel, byLine, catalogCountText, filterPackCards, packCategories, packCategoryLabel, packCategoryOf, packIdCategory, pillParts, selectionSummary, skillText, toggleDraft,
  type PackActive, type PackCard, type PackCatalogState, type PackSuggestion, type SkillLang,
} from '../../lib/agentiskills'
import './agentiskills.css'
import { packCover, type PackCover } from './packCovers'
import { lineStatusWord, type LineStatusKind } from '../../lib/lineStatus'

const MARK = () => brandAsset('/minimalistLogo.png')

const Ext = () => (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ opacity: .7 }}><path d="M7 17 17 7M8 7h9v9" /></svg>
)
const XIcon = ({ size = 12 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
)
function Animated3DPreview() {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  const [reducedMotion, setReducedMotion] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    const node = ref.current
    const observer = node && 'IntersectionObserver' in window
      ? new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting === true), { threshold: 0.1 })
      : null
    if (observer && node) observer.observe(node)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateMotion = () => setReducedMotion(motion.matches)
    const updateVisibility = () => setPageVisible(document.visibilityState !== 'hidden')
    updateMotion()
    updateVisibility()
    motion.addEventListener?.('change', updateMotion)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      observer?.disconnect()
      motion.removeEventListener?.('change', updateMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [])

  const animate = visible && pageVisible && !reducedMotion
  return (
    <div ref={ref} className="ags-3d-preview" aria-hidden="true" data-3d-preview data-preview-motion={animate ? 'running' : 'paused'}>
      <span className="ags-3d-shadow" />
      <div className="ags-3d-cube">
        <i className="front" /><i className="back" /><i className="right" />
        <i className="left" /><i className="top" /><i className="bottom" />
      </div>
    </div>
  )
}

/** Reduced motion, or the phone's card (its crop of the loop is mostly dark): the cover stands still. */
const STILL_QUERIES = ['(prefers-reduced-motion: reduce)', '(max-width: 580px)']
const isStill = () => STILL_QUERIES.some(q => window.matchMedia(q).matches)

/** The embedded cover: the picture, or its muted loop. */
function CoverArt({ id, cover }: { id: string; cover: PackCover }) {
  const [still, setStill] = useState(isStill)
  useEffect(() => {
    const queries = STILL_QUERIES.map(q => window.matchMedia(q))
    const update = () => setStill(isStill())
    update()
    queries.forEach(q => q.addEventListener?.('change', update))
    return () => queries.forEach(q => q.removeEventListener?.('change', update))
  }, [])
  if (cover.video && !still) {
    return <video className="ags-art ags-cover" data-pack-cover={id} src={cover.video} poster={cover.image} muted autoPlay loop playsInline aria-hidden="true" tabIndex={-1} />
  }
  return (
    <picture aria-hidden="true">
      {cover.mobile && <source media="(max-width: 580px)" srcSet={cover.mobile} />}
      <img className="ags-art ags-cover" data-pack-cover={id} src={cover.image} alt="" />
    </picture>
  )
}

/**
 * The card's media: the pack's embedded cover (`packCovers.ts`), or — for a pack without one — the art of the
 * approved prototype r2-a (a site window, a video frame or a 3D cube in an orbit). A remote thumb never goes
 * into the picker; `poster` is the popover, which shows a real thumb when there is one.
 */
function PackMedia({ card, lang, poster }: { card: PackCard; lang: SkillLang; poster?: boolean }) {
  const kind = card.proofs[0]?.kind ?? 'site'
  const thumb = poster ? card.proofs.find(p => p.thumb)?.thumb : undefined
  const is3d = kind === 'image' || /(?:^|\W)3d(?:$|\W)/i.test(packCategoryOf(card))
  const byId = packIdCategory(card)
  const art = byId ? (byId === '3d' ? 'd3' : byId) : kind === 'video' ? 'video' : is3d ? 'd3' : 'site'
  const cover = thumb ? undefined : packCover(card.id)
  return (
    <div className={`ags-media${art === 'd3' ? ' is-3d' : ''}`}>
      {thumb
        ? <div className="ags-art" style={{ backgroundImage: `url("${thumb.replace(/"/g, '%22')}")` }} />
        : cover ? <CoverArt id={card.id} cover={cover} />
        : (
          <div className={`ags-art ${art}`} aria-hidden="true">
            {art === 'site' && (
              <div className="ags-site-frame">
                <div className="ags-site-top"><i /><i /><i /></div>
                <div className="ags-site-copy">
                  <small>{skillText(lang, 'agentiskills.art.kicker')}</small>
                  <strong>{skillText(lang, 'agentiskills.art.line')}</strong>
                  <span />
                </div>
                <div className="ags-site-sphere" /><div className="ags-site-orbit" />
              </div>
            )}
            {art === 'video' && <><div className="ags-video-frame" /><div className="ags-video-sphere" /><div className="ags-play">▶</div><div className="ags-timeline" /></>}
            {art === 'd3' && <div className="ags-orbit" />}
          </div>
        )}
      {art === 'd3' && !thumb && !cover && <Animated3DPreview />}
      <span className="ags-tag">{skillText(lang, art === 'video' ? 'agentiskills.kind.video' : art === 'd3' ? 'agentiskills.kind.image' : 'agentiskills.kind.site')}</span>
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
      <PackMedia card={card} lang={lang} poster />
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
      <button data-agx-write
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
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
  )).filter(el => !el.closest('[inert],[hidden]'))
}

export function AgentiskillsModal({ lang, state, packs, chosen, onCancel, onConfirm }: {
  lang: SkillLang; state: PackCatalogState; packs: PackCard[]; chosen: string[]
  onCancel: () => void; onConfirm: (ids: string[]) => void
}) {
  const [draft, setDraft] = useState<string[]>(chosen)
  const [search, setSearch] = useState('')
  const [settledSearch, setSettledSearch] = useState('')
  const [category, setCategory] = useState(ALL_PACK_CATEGORIES)
  const gridRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  const searchRef = useRef(search)
  searchRef.current = search
  const isMobile = useIsMobile()
  useEffect(() => {
    const t = setTimeout(() => ((gridRef.current?.querySelector('[data-pack-card]') as HTMLElement | null) ?? closeRef.current)?.focus(), 60)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        // typed text goes first; only an Esc on an empty search closes (and discards the selection)
        if (searchRef.current) { e.preventDefault(); searchRef.current = ''; setSearch(''); setSettledSearch(''); return }
        cancelRef.current(); return
      }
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
  useEffect(() => {
    const timer = setTimeout(() => setSettledSearch(search), 120)
    return () => clearTimeout(timer)
  }, [search])
  const n = draft.length
  const categories = packCategories(packs)
  const filteredPacks = filterPackCards(packs, settledSearch, category, lang)
  const narrowed = settledSearch.trim() !== '' || category !== ALL_PACK_CATEGORIES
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
              <div className="ags-picker-body">
                <div className="ags-controls">
                  <label className="ags-search-wrap">
                    <span className="ags-search-icon" aria-hidden>⌕</span>
                    <input
                      className="ags-search"
                      type="search"
                      aria-label={skillText(lang, 'agentiskills.search')}
                      placeholder={skillText(lang, isMobile ? 'agentiskills.searchPlaceholderShort' : 'agentiskills.searchPlaceholder')}
                      value={search}
                      onChange={event => setSearch(event.currentTarget.value)}
                    />
                  </label>
                  <div className="ags-categories" role="group" aria-label={skillText(lang, 'agentiskills.category.filter')}>
                    <button type="button" className={`ags-category${category === ALL_PACK_CATEGORIES ? ' active' : ''}`} aria-pressed={category === ALL_PACK_CATEGORIES} onClick={() => setCategory(ALL_PACK_CATEGORIES)}>
                      {skillText(lang, 'agentiskills.category.all')}
                    </button>
                    {categories.map(value => (
                      <button key={value} type="button" className={`ags-category${category === value ? ' active' : ''}`} aria-pressed={category === value} onClick={() => setCategory(value)}>
                        {packCategoryLabel(value, lang)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ags-body-label">
                  <span>{skillText(lang, 'agentiskills.choose')}</span>
                  <span className="ags-count" aria-live="polite">{catalogCountText(filteredPacks.length, narrowed, lang)}</span>
                </div>
                {filteredPacks.length > 0 ? <div className="ags-grid" ref={gridRef}>
                {filteredPacks.map(card => {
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
                      onClick={e => { if ((e.target as HTMLElement).closest('a,summary,button,input')) return; setDraft(d => toggleDraft(d, card.id)) }}
                      onKeyDown={e => {
                        if ((e.key === ' ' || e.key === 'Enter') && e.target === e.currentTarget) { e.preventDefault(); setDraft(d => toggleDraft(d, card.id)) }
                      }}
                    >
                      <PackMedia card={card} lang={lang} />
                      <div className="ags-body">
                        <h3>{card.title}</h3>
                        {card.oneLiner && <p className="one">{card.oneLiner}</p>}
                        {card.proofs.length > 0 && (
                          <div className="ags-proofs">
                            {card.proofs.map((p, i) => p.url
                              ? <a key={i} className="ags-proof" href={p.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}><span className="t">{p.label}</span><Ext /></a>
                              : <span key={i} className="ags-proof soon"><span className="t">{p.label} <span className="soon-tag">· {skillText(lang, 'agentiskills.proofSoon')}</span></span></span>)}
                          </div>
                        )}
                        {card.canDo.length > 0 && (
                          <details className="ags-details" onClick={e => e.stopPropagation()}>
                            <summary>{skillText(lang, 'agentiskills.details')}</summary>
                            <ul className="ags-can" aria-label={skillText(lang, 'agentiskills.canDo')}>
                              {card.canDo.map((item, i) => <li key={i}>{item}</li>)}
                            </ul>
                          </details>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div> : (
                <div className="ags-filtered-empty" role="status">
                  <p>{skillText(lang, 'agentiskills.filteredEmpty')}</p>
                  <button type="button" className="ags-clear" onClick={() => { setSearch(''); setSettledSearch(''); setCategory(ALL_PACK_CATEGORIES) }}>{skillText(lang, 'agentiskills.clearFilters')}</button>
                </div>
              )}
              </div>
            )}
          <div className="ags-foot">
            <span className="sum" aria-live="polite">{n ? <><b>{n}</b>{selectionSummary(n, lang).slice(String(n).length)}</> : selectionSummary(0, lang)}</span>
            <span className="sp" />
            <button type="button" className="ags-btn" onClick={onCancel}>{skillText(lang, 'agentiskills.cancel')}</button>
            <button data-agx-write type="button" className="ags-btn ok" data-agentiskills-ok disabled={note !== null || addDisabled(n, chosen.length)} onClick={() => onConfirm(draft)}>{addLabel(n, lang)}</button>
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
              <button data-agx-write type="button" className="ags-x" data-chip-x aria-label={skillText(lang, 'agentiskills.remove', { title })} onClick={() => { setOpen(null); onRemove(id) }}><XIcon /></button>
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
              <button data-agx-write type="button" className="ags-btn" disabled={disabled} onClick={() => { setSent('declined'); onAnswer(false) }}>{skillText(lang, 'agentiskills.notNow')}</button>
              <button data-agx-write type="button" className="ags-btn ok" disabled={disabled} onClick={() => { setSent('accepted'); onAnswer(true) }}>{skillText(lang, 'agentiskills.use')}</button>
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
