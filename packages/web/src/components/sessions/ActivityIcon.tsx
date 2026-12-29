import { useState } from 'react'
import { BookOpen, Bot, Brain, ClipboardList, FilePlus, FilePen, Globe, Plug, Search, Sparkles, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'
import { brandAsset } from '../../lib/brand'
import { activityIconKind, activityMcpServer, isBrowserStep, type ActivityKind, type ActivityStep } from '../../lib/toolActivity'

const ICONS: Record<ActivityKind, LucideIcon> = {
  read: BookOpen, edit: FilePen, write: FilePlus, run: SquareTerminal, search: Search,
  web: Globe, memory: Brain, delegate: Bot, plan: ClipboardList, skill: Sparkles,
  mcp: Plug, other: Wrench,
}

/** The colour of each kind — shared by the run headers, the duration bars and the live line, so one kind reads as one colour. */
export const ACTIVITY_COLOR: Record<ActivityKind, string> = {
  read: 'var(--text-tertiary)', edit: 'var(--accent-green)', write: 'var(--accent-green)', run: 'var(--accent-amber)',
  search: 'var(--accent-blue)', web: 'var(--accent-cyan)', memory: 'var(--accent-purple)', delegate: 'var(--accent-purple)',
  plan: 'var(--text-tertiary)', skill: 'var(--accent-purple)', mcp: 'var(--accent-amber)', other: 'var(--text-tertiary)',
}
/** A browser run (the `agentistics_browser_*` tools) is cyan like the web; every other kind keeps its own. */
export function runColor(kind: ActivityKind, browser: boolean): string {
  return browser ? ACTIVITY_COLOR.web : ACTIVITY_COLOR[kind]
}

/** One kind's glyph at a chosen size and colour (the run header and the live line; `ActivityIcon` stays the summary's). */
export function KindIcon({ kind, size = 14, color, browser }: { kind: ActivityKind; size?: number; color?: string; browser?: boolean }) {
  const Icon = browser ? Globe : ICONS[kind]
  return <span aria-hidden="true" data-kind-icon={browser ? 'browser' : kind} style={{
    display: 'inline-flex', width: size, height: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    color: color ?? runColor(kind, Boolean(browser)),
  }}><Icon size={size} /></span>
}

/** Only real, locally available server marks; unknown servers keep the plug glyph. */
export function activityMcpLogo(server: string | undefined): string | undefined {
  return server === 'agentistics' ? brandAsset('/minimalistLogo.png') : undefined
}

function McpMark({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? <Plug size={14} /> : <img src={src} alt="" width={14} height={14}
    style={{ objectFit: 'contain' }} onError={() => setFailed(true)} />
}

/** Same 14px slot and inherited muted colour as SystemEventRow's info icon. */
export function ActivityIcon({ steps }: { steps: readonly ActivityStep[] }) {
  const kind = activityIconKind(steps)
  // A group made mostly of the built-in browser's tools wears the browser's globe, not the generic MCP plug.
  const browser = kind === 'mcp' && steps.filter(isBrowserStep).length * 2 >= steps.length
  const Icon = browser ? Globe : ICONS[kind]
  const logo = kind === 'mcp' && !browser ? activityMcpLogo(activityMcpServer(steps)) : undefined
  return <span aria-hidden="true" data-activity-icon={kind} style={{
    display: 'inline-flex', width: 14, height: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  }}>{logo ? <McpMark key={logo} src={logo} /> : <Icon size={14} />}</span>
}
