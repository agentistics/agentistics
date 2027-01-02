/**
 * SessionBrowser — a session's browser, split in the two places it appears (NAVEGADOR.PAINEL-DIREITO):
 *
 *  - in the CONVERSATION, `useChatBrowser` yields one compact `BrowserSequenceCard` per run of browser calls
 *    (never the screen) and asks the page to put the panel in front when the agent starts browsing;
 *  - in the SIDE PANEL (and the phone's drawer), `SessionBrowserPane` shows the session's live browser where
 *    the person's own browser was, with a switch between the two. It is the same `BrowserSessionCard`, so the
 *    padlock, tabs, float and caption are unchanged.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, PictureInPicture2, X } from 'lucide-react'
import { BrowserSessionCard } from './BrowserSessionCard'
import { BrowserSequenceCard } from './BrowserSequenceCard'
import { LabelButton } from '../nay/NayWindowFrame'
import { dockBrowser, floatBrowser, sessionWindowId, updateBrowserWindows, useBrowserPlace } from '../../lib/browserWindows'
import { browserPlaceName, browserSequences, type SequenceTurn } from '../../lib/browserSequence'
import { requestBrowserFocus, useBrowserFocusNonce } from '../../lib/browserFocus'
import { useSessionBrowserInfo, type OpenStream } from '../../hooks/useBrowserScreen'
import { useIsMobile } from '../../hooks/useIsMobile'
import { GlobeSearchIcon } from '../../lib/panelIcons'
import { openVaultPage } from '../../lib/browserCard'

export interface ChatBrowserCard {
  /** Index into `turns` the card follows (`turns.length` = the end). */
  anchor: number
  key: string
  node: ReactNode
}

/**
 * The conversation's side. `ready` = the transcript has been read: what is already there when a session is
 * opened is history, not the agent starting to browse now.
 */
export function useChatBrowser(
  sessionId: string,
  turns: readonly SequenceTurn[],
  opts: { lang: 'pt' | 'en'; ready: boolean; onUnhandledClick?: () => void },
): ChatBrowserCard[] {
  const info = useSessionBrowserInfo(sessionId)
  const live = info?.live === true
  const sequences = useMemo(() => browserSequences(turns), [turns])
  const last = sequences[sequences.length - 1]
  const seen = useRef<{ session: string; key: string | null; live: boolean | null } | null>(null)
  useEffect(() => {
    if (seen.current?.session !== sessionId) seen.current = null
    if (!opts.ready) return
    const key = last?.key ?? null
    const nowLive = info === null ? null : info.live
    const before = seen.current
    seen.current = { session: sessionId, key, live: nowLive ?? before?.live ?? null }
    if (!before) return
    const started = key !== null && key !== before.key
    const opened = before.live === false && nowLive === true
    if (started || opened) requestBrowserFocus(sessionId, 'auto')
  }, [sessionId, opts.ready, last?.key, info === null ? null : info.live])

  const onOpen = () => { if (!requestBrowserFocus(sessionId, 'click')) opts.onUnhandledClick?.() }
  const cards = sequences.map((s, i): ChatBrowserCard => {
    const newest = i === sequences.length - 1
    return {
      anchor: s.start,
      key: s.key,
      node: (
        <BrowserSequenceCard
          lang={opts.lang} onOpen={onOpen}
          running={newest && live}
          closed={newest && info !== null && !info.live}
          place={newest && live ? browserPlaceName(info.url || s.url, info.title) : browserPlaceName(s.url)}
        />
      ),
    }
  })
  // A harness with no chat reader (or a call not in the transcript yet): the host still says there is a browser.
  if (cards.length === 0 && live) {
    cards.push({ anchor: turns.length, key: 'live', node: <BrowserSequenceCard lang={opts.lang} onOpen={onOpen} running place={browserPlaceName(info.url, info.title)} /> })
  }
  return cards
}

export interface SessionBrowserPaneProps {
  managedId: string
  lang: 'pt' | 'en'
  title?: string
  /** The person's own browser, drawn whenever the switch is on "mine" or the session has no browser. */
  personal: ReactNode
  /** The slot's own full screen / minimize / gear trio. */
  controls?: ReactNode
  onClose: () => void
  openStream?: OpenStream
}

/**
 * The panel's side. The AGENT's browser is shown while it is live, or once the agent has asked for the panel
 * (the status poll may not have seen it yet); the person's choice on the switch wins until the next request.
 */
export function SessionBrowserPane({ managedId, lang, title, personal, controls, onClose, openStream }: SessionBrowserPaneProps) {
  const pt = lang === 'pt'
  const mobile = useIsMobile()
  const info = useSessionBrowserInfo(managedId)
  const nonce = useBrowserFocusNonce(managedId)
  const place = useBrowserPlace(sessionWindowId(managedId))
  const [choice, setChoice] = useState<'agent' | 'mine' | null>(null)
  useEffect(() => { setChoice(null) }, [managedId, nonce])
  const live = info?.live === true
  const offered = live || nonce > 0
  const view = choice ?? (offered ? 'agent' : 'mine')
  const tab = (id: 'agent' | 'mine', label: string) => (
    <button
      type="button" role="tab" aria-selected={view === id} data-browser-view={id} onClick={() => setChoice(id)}
      style={{
        minHeight: mobile ? 44 : 24, padding: '0 10px', border: 'none', borderRadius: 7, cursor: 'pointer',
        fontFamily: 'inherit', fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap',
        background: view === id ? 'var(--bg-elevated)' : 'transparent', color: view === id ? 'var(--text-primary)' : 'var(--text-tertiary)',
      }}
    >{label}</button>
  )
  const switcher = offered ? (
    <div role="tablist" aria-label={pt ? 'Qual navegador' : 'Which browser'} style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
      {tab('agent', pt ? 'Do agente' : "Agent's")}
      {tab('mine', pt ? 'Meu' : 'Mine')}
    </div>
  ) : null
  if (view === 'mine') {
    return (
      <div data-browser-pane="mine" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
        {switcher && <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-card)', flexShrink: 0 }}>{switcher}</div>}
        {personal}
      </div>
    )
  }
  return (
    <div data-browser-pane="agent" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, background: 'var(--bg-card)' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0, padding: mobile ? '8px 12px' : '8px 12px', borderBottom: '1px solid var(--border)' }}>
        <span style={{ color: 'var(--anthropic-orange)', display: 'inline-flex', flexShrink: 0 }}><GlobeSearchIcon size={15} /></span>
        {switcher}
        <span style={{ flex: 1 }} />
        {controls ?? (
          <button type="button" className="ag-tap-icon" data-browser-pane-close onClick={onClose}
            aria-label={pt ? 'Fechar painel do navegador' : 'Close browser panel'} title={pt ? 'Fechar painel' : 'Close panel'}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: mobile ? 44 : 26, height: mobile ? 44 : 22, padding: 0, borderRadius: 6, border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)', color: 'var(--text-secondary)', cursor: 'pointer' }}
          ><X size={13} /></button>
        )}
      </header>
      {place !== 'docked' ? (
        <div data-browser-floating={place} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center', color: 'var(--text-secondary)' }}>
          <PictureInPicture2 size={28} aria-hidden style={{ color: 'var(--text-tertiary)' }} />
          <div style={{ fontSize: 12.5 }}>{place === 'minimized'
            ? (pt ? 'Navegador minimizado numa janela flutuante.' : 'Browser minimized in a floating window.')
            : (pt ? 'Navegador flutuando numa janela.' : 'Browser floating in a window.')}</div>
          <LabelButton icon={<ArrowDownToLine size={13} />} label={pt ? 'Voltar para a barra' : 'Back to the sidebar'}
            title={pt ? 'Voltar o navegador para a barra da direita' : 'Put the browser back in the right sidebar'}
            onClick={() => updateBrowserWindows(s => dockBrowser(s, sessionWindowId(managedId)))} />
        </div>
      ) : live ? (
        <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', padding: mobile ? 0 : 8, boxSizing: 'border-box' }}>{/* @overlay-intentional: under the pane header; the drawer already pads for the status bar */}
          <BrowserSessionCard
            managedId={managedId} lang={lang} fill onOpenVault={openVaultPage} openStream={openStream}
            onFloat={() => updateBrowserWindows((s, vp) => floatBrowser(s, sessionWindowId(managedId), vp, title))}
          />
        </div>
      ) : (
        <div data-browser-agent-empty style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', fontSize: 12, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
          {info === null ? (pt ? 'Abrindo o navegador do agente…' : "Opening the agent's browser…") : (pt ? 'O navegador desta sessão está fechado.' : "This session's browser is closed.")}
        </div>
      )}
    </div>
  )
}
