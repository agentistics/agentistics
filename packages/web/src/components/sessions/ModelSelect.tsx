/**
 * ModelSelect — the model picker, pulled out of `NewSessionModal`'s step 1 so a second dialog (the
 * staged-session compose panel, t-918cc82233) does not restate it as a free-text field.
 *
 * CLOSED wherever the list is the CLI's own (`modelsSource: 'cli'` — the account's real set): a
 * typed id there could only be one the CLI does not offer. OPEN (`freeText`) where the list is the
 * server's fallback table, which cannot name every id the CLI accepts — there a closed picker would
 * forbid models that work. The typed id is checked for shape here and again on the server.
 *
 * It is built the way `FiltersBar`'s value pickers are built — a trigger, a popover, one checked
 * row per value — rather than a bare `<select>`, which on every platform draws the OS's own menu: a
 * control that ignores this application's palette and its 44px mobile target.
 *
 * WHAT A ROW SAYS: the name the harness's own CLI prints, and — only when the two differ — the id
 * that will actually be sent, in the trailing tag. `opus`/`Opus 5` are the same model under two
 * names, and a picker that shows only one of them leaves the reader unable to match what they chose
 * against what the CLI reports back. Where the harness publishes no name, `label === id` and the
 * tag is ABSENT rather than a repetition.
 *
 * The popover is constrained to the trigger's own width (`left: 0; right: 0`), so it cannot give
 * the page a horizontal scrollbar at any viewport.
 *
 * `open` is the CALLER's state: a dialog that owns the keyboard needs `esc` to close this before it
 * closes the dialog itself.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, TriangleAlert } from 'lucide-react'
import { findModel } from '@agentistics/core'
import { useIsMobile } from '../../hooks/useIsMobile'
import { modelDisplay } from '../../lib/wizardSteps'
import { inputStyle } from './formBits'
import { typedModelId } from '../../lib/chatModel'
import { groupModels, trainsOnData } from '../../lib/modelGroups'
import { Button } from '../../pages/settings/primitives'
import { ChipButton, ChipMenu } from './ChipMenu'

export interface ModelSelectProps {
  lang: 'pt' | 'en'
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The id, or `''` for "leave it to the assistant". */
  value: string
  onChange: (id: string) => void
  options: { id: string; label: string; also?: string[] }[]
  /** The sentence for the unset row — what happens when nothing is picked, in words. */
  unsetLabel: string
  /** Also accept a typed id — true only where the list is the incomplete fallback table. */
  freeText?: boolean
  /** The trigger's accessible name, when the list is not models (the native wizard's provider). */
  ariaLabel?: string
  /** Optional default controls: callers without these keep the ordinary model picker. */
  defaultModel?: string
  onDefaultChange?: (id: string) => void
  assistantLabel?: string
  /**
   * `chip` (the New session control row): a composer-style chip opening the list in a popover (a
   * sheet on a phone). The ★ default lives in each ROW of that list — the standalone "★ Padrão"
   * button and its two-line explanation are the field variant's, and are not drawn.
   */
  variant?: 'field' | 'chip'
  fill?: boolean
  /** Chip variant only: half of the joined model · effort pill. */
  joined?: boolean
}

export function ModelSelect({ lang, open, onOpenChange, value, onChange, options, unsetLabel, freeText, ariaLabel, defaultModel, onDefaultChange, assistantLabel, variant = 'field', fill, joined }: ModelSelectProps) {
  const chip = variant === 'chip'
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [menuAbove, setMenuAbove] = useState(false)
  useEffect(() => {
    if (!open || !isMobile || !onDefaultChange || !wrapRef.current) { setMenuAbove(false); return }
    const row = wrapRef.current.firstElementChild!.getBoundingClientRect()
    let bottom = window.innerHeight
    for (let parent = wrapRef.current.parentElement; parent; parent = parent.parentElement) {
      if (/(auto|scroll|hidden)/.test(getComputedStyle(parent).overflowY)) {
        bottom = Math.min(bottom, parent.getBoundingClientRect().bottom)
      }
    }
    // On a narrow screen the assistant chips can put the picker next to the footer. Open upward
    // there so the scrollable list and its 44px actions stay inside the wizard's clipping bounds.
    setMenuAbove(bottom - row.bottom < 260 && row.top > 300)
  }, [open, isMobile, onDefaultChange])

  useEffect(() => {
    // The chip's popover is portalled out of `wrapRef`; `ChipMenu` owns outside-click there.
    if (!open || chip) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onOpenChange(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, onOpenChange])

  const chosen = modelDisplay(options, value)
  const rowHeight = isMobile ? 44 : undefined

  const groups = groupModels(options)
  const trainsLabel = pt ? 'treina com seus dados' : 'trains on your data'
  const starred = !!value && value === defaultModel
  const defaultLabel = (id: string, label: string) => !id
    ? (pt ? `Escolha um modelo para definir como padrão de ${assistantLabel}` : `Choose a model to set as default for ${assistantLabel}`)
    : id === defaultModel
    ? (pt ? `Remover ${label} como modelo padrão de ${assistantLabel}` : `Remove ${label} as the default model for ${assistantLabel}`)
    : (pt ? `Usar ${label} como modelo padrão de ${assistantLabel}` : `Use ${label} as the default model for ${assistantLabel}`)

  const row = (key: string, selected: boolean, label: string, tag: string | null, pick: () => void, warn?: string) => (
    <div key={key} style={{ display: 'flex', alignItems: 'center', minWidth: 0, borderRadius: 6, background: selected ? 'var(--anthropic-orange-dim)' : 'transparent' }}>
    <button data-agx-write
      type="button"
      role="option"
      aria-selected={selected}
      onClick={() => { pick(); onOpenChange(false) }}
      style={{
        display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, width: '100%',
        padding: isMobile ? '0 10px' : '7px 10px', minHeight: rowHeight, boxSizing: 'border-box',
        borderRadius: 6, border: 'none', cursor: 'pointer',
        background: 'transparent',
        color: selected ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
        fontSize: 12.5, fontFamily: 'inherit', textAlign: 'left',
      }}
      onMouseEnter={e => { if (!selected) (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-card-hover)' }}
      onMouseLeave={e => { if (!selected) (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
    >
      <span style={{ width: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {selected && <Check size={12} strokeWidth={3} />}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </span>
      {/* The id, and only when it is not already the label — `modelDisplay`'s rule. */}
      {tag && !(isMobile && onDefaultChange) && <ModelId id={tag} />}
      {/* Owner rule: a model that trains on the user's data is never presented as safe. */}
      {warn && (
        <span
          data-model-warning
          title={warn}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0,
            fontSize: 10.5, color: 'var(--accent-amber, #d97706)',
          }}
        >
          <TriangleAlert size={11} aria-hidden />
          {warn}
        </span>
      )}
    </button>
    {key && onDefaultChange && (
      <Button write
        aria-label={defaultLabel(key, label)}
        aria-pressed={key === defaultModel}
        onClick={() => { onDefaultChange(key === defaultModel ? '' : key); onChange(key) }}
        style={{ width: 'auto', flexShrink: 0, border: 'none', fontSize: 11, padding: '6px', color: key === defaultModel ? 'var(--anthropic-orange-light)' : 'var(--text-tertiary)' }}
      >
        {key === defaultModel ? (pt ? '★ padrão' : '★ default') : (pt ? '☆ usar como padrão' : '☆ use as default')}
      </Button>
    )}
    </div>
  )

  const listBody = (
    <>
      {/* The unset row FIRST, and named — "no model" is a decision the CLI acts on, not a
          blank. It is also the row the picker opens on, so it may never be hard to find. */}
      {row('', value === '', unsetLabel, null, () => onChange(''))}
      <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
      {(groups ?? [{ provider: '', options }]).map(g => (
        <div key={g.provider || '_'} role="group" aria-label={g.provider || undefined}>
          {groups && g.provider && (
            <div style={{ padding: '6px 10px 2px', fontSize: 10.5, letterSpacing: 0.4, color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
              {g.provider}
            </div>
          )}
          {g.options.map(o => {
            const shown = modelDisplay(options, o.id)!
            return row(o.id, findModel(options, value)?.id === o.id, shown.label, shown.id, () => onChange(o.id), trainsOnData(o.id) ? trainsLabel : undefined)
          })}
        </div>
      ))}
      {freeText && (
        <TypedModel lang={lang} onPick={id => { onChange(id); onOpenChange(false) }} />
      )}
    </>
  )

  if (chip) {
    return (
      <div ref={wrapRef} style={{ minWidth: 0, maxWidth: '100%', ...(fill ? { width: '100%' } : {}) }}>
        <ChipMenu
          fill={fill}
          open={open}
          onOpenChange={onOpenChange}
          lang={lang}
          title={ariaLabel ?? (pt ? 'Modelo' : 'Model')}
          minWidth={340}
          trigger={({ open: isOpen, toggle }) => (
            <ChipButton
              open={isOpen}
              joined={joined}
              onClick={toggle}
              aria-label={ariaLabel ?? (pt ? 'Modelo' : 'Model')}
              style={{ fontWeight: chosen ? 650 : 500, color: chosen ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
            >
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{chosen ? chosen.label : unsetLabel}</span>
              {starred && <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--anthropic-orange-light)' }}>{pt ? 'padrão' : 'default'}</span>}
            </ChipButton>
          )}
        >
          <div role="listbox" aria-label={ariaLabel ?? (pt ? 'Modelo' : 'Model')}>{listBody}</div>
        </ChipMenu>
      </div>
    )
  }

  return (
    <div ref={wrapRef}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
      <div style={{ position: isMobile && onDefaultChange ? 'static' : 'relative', flex: 1, minWidth: 0 }}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? (pt ? 'Modelo' : 'Model')}
        onClick={() => onOpenChange(!open)}
        style={{
          ...inputStyle,
          display: 'flex', alignItems: 'center', gap: 8,
          paddingLeft: 12, paddingRight: 10, minHeight: isMobile ? 44 : undefined,
          cursor: 'pointer', textAlign: 'left',
          borderColor: open ? 'var(--anthropic-orange)' : 'var(--border-subtle)',
        }}
      >
        <span style={{
          flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: chosen ? 'var(--text-primary)' : 'var(--text-tertiary)',
        }}>
          {chosen ? chosen.label : unsetLabel}
          {starred && <span style={{ marginLeft: 8, fontSize: 10, color: 'var(--anthropic-orange-light)' }}>{pt ? 'padrão' : 'default'}</span>}
        </span>
        {chosen?.id && !(isMobile && onDefaultChange) && <ModelId id={chosen.id} />}
        <ChevronDown size={14} style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel ?? (pt ? 'Modelo' : 'Model')}
          style={{
            position: 'absolute', ...(menuAbove ? { bottom: 'calc(100% + 4px)' } : { top: 'calc(100% + 4px)' }), left: 0, right: 0, zIndex: 10,
            background: 'var(--bg-elevated)', border: '1px solid var(--border)',
            borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
            maxHeight: 260, overflowY: 'auto', overflowX: 'hidden',
            boxSizing: 'border-box', padding: 6,
          }}
        >
          {listBody}
        </div>
      )}
      </div>
      {onDefaultChange && (
        <Button write
          disabled={!value || !findModel(options, value)}
          aria-label={defaultLabel(value, chosen?.label ?? value)}
          aria-pressed={starred}
          onClick={() => onDefaultChange(starred ? '' : value)}
          style={{ width: 'auto', flexShrink: 0, whiteSpace: 'nowrap', ...(starred ? { color: 'var(--anthropic-orange-light)', border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange-dim)' } : {}) }}
        >{starred ? '★' : '☆'} {pt ? 'Padrão' : 'Default'}</Button>
      )}
      </div>
      {onDefaultChange && <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-tertiary)' }}>
        {pt ? `★ marca o modelo que toda nova sessão de ${assistantLabel} já abre escolhido. Clique de novo para voltar ao padrão do assistente.`
          : `★ marks the model selected when you open a new ${assistantLabel} session. Click again to return to the assistant’s default.`}
      </div>}
    </div>
  )
}

/**
 * A typed model id — the row a picker adds where its list is the fallback table. A form, so `enter`
 * submits; the button is disabled until the text is a usable id (one token, never flag-shaped).
 */
export function TypedModel({ lang, onPick }: { lang: 'pt' | 'en'; onPick: (id: string) => void }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const [text, setText] = useState('')
  const id = typedModelId(text)
  return (
    <form
      onSubmit={e => { e.preventDefault(); if (id) onPick(id) }}
      style={{ display: 'flex', gap: 6, padding: '6px 4px 2px', borderTop: '1px solid var(--border)', marginTop: 4 }}
    >
      <input
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder={pt ? 'outro id de modelo…' : 'other model id…'}
        aria-label={pt ? 'Id de modelo' : 'Model id'}
        style={{ ...inputStyle, flex: 1, minWidth: 0, minHeight: isMobile ? 44 : undefined }}
      />
      <button data-agx-write
        type="submit"
        disabled={!id}
        style={{
          flexShrink: 0, padding: '0 12px', minHeight: isMobile ? 44 : 32, borderRadius: 6,
          border: '1px solid var(--border)', background: 'transparent', fontFamily: 'inherit', fontSize: 12,
          color: id ? 'var(--text-primary)' : 'var(--text-tertiary)', cursor: id ? 'pointer' : 'default',
        }}
      >
        {pt ? 'Usar' : 'Use'}
      </button>
    </form>
  )
}

/** The id beside a model's name. Monospace and quiet: it is what is SENT, not what is read. */
export function ModelId({ id }: { id: string }) {
  return (
    <span style={{
      flexShrink: 1, minWidth: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10.5, color: 'var(--text-tertiary)',
      fontFamily: 'var(--font-mono, ui-monospace, monospace)',
    }}>{id}</span>
  )
}
