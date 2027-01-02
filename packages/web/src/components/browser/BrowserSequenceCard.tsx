/**
 * BrowserSequenceCard — what the conversation shows for a run of browser calls (NAVEGADOR.PAINEL-DIREITO): the
 * browser itself is in the side panel, so this is one compact row, in the tool-activity card's own clothes,
 * that takes the focus there. No screen is drawn here.
 */
import { ChevronRight, Globe, Loader } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'

export interface BrowserSequenceCardProps {
  lang: 'pt' | 'en'
  /** "google.com · Google", or '' when nothing names the page yet. */
  place: string
  /** The agent is browsing right now (the newest sequence of a live browser). */
  running: boolean
  /** The newest sequence of a session whose browser has been closed. */
  closed?: boolean
  onOpen: () => void
}

export function BrowserSequenceCard({ lang, place, running, closed = false, onOpen }: BrowserSequenceCardProps) {
  const pt = lang === 'pt'
  const mobile = useIsMobile()
  const title = running ? (pt ? 'Usando o navegador' : 'Using the browser') : (pt ? 'Usou o navegador' : 'Used the browser')
  const where = closed
    ? (pt ? 'navegador fechado' : 'browser closed')
    : mobile ? (pt ? 'toque para abrir' : 'tap to open') : (pt ? 'aberto no painel lateral' : 'open in the side panel')
  return (
    <button
      type="button" data-browser-sequence data-running={running ? '' : undefined} onClick={onOpen}
      style={{
        display: 'flex', alignItems: 'center', gap: 10, width: 'fit-content', maxWidth: '100%', minWidth: 0,
        minHeight: mobile ? 44 : 40, padding: '6px 10px 6px 12px', boxSizing: 'border-box', textAlign: 'left',
        background: 'color-mix(in srgb, var(--bg-surface) 70%, transparent)', border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)', font: 'inherit', color: 'inherit', cursor: 'pointer',
      }}
    >
      <Globe size={16} aria-hidden style={{ flexShrink: 0, color: 'var(--anthropic-orange)' }} />
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 1 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
          {title}
          {running && <Loader size={12} className="ag-working-spin" aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />}
        </span>
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', overflowWrap: 'anywhere' }}>
          {place ? <><span data-browser-place style={{ color: 'var(--text-secondary)' }}>{place}</span>{' · '}</> : null}{where}
        </span>
      </span>
      <ChevronRight size={14} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
    </button>
  )
}
