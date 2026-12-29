import { fmt } from '@agentistics/core'
import { SkeletonBlock } from './StatCard'

/**
 * The header's "sessions · cost · tokens" strip, shared by the desktop fleet tab and the phone's
 * collapsible one.
 *
 * While the payload on screen is a SUBSET of the history (`slim`/`quick`: the newest sessions only)
 * these three are sums over that subset — real-looking numbers that change when the full build lands —
 * so the strip draws placeholders instead, the same rule the Overview's cards follow.
 */
export interface HeaderTotalsProps {
  /** `isSubsetPayload(data)`. */
  subset: boolean
  lang: 'pt' | 'en' | string
  sessions: number
  costText: string
  costTitle?: string
  tokens: number
  tokensTitle?: string
  /** The desktop tab says "1 sessão"; the phone's row always uses the plural. */
  singular?: boolean
}

export function HeaderTotals({ subset, lang, sessions, costText, costTitle, tokens, tokensTitle, singular = false }: HeaderTotalsProps) {
  const pt = lang === 'pt'
  if (subset) {
    return (
      <span aria-busy="true" data-testid="header-totals-loading" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <SkeletonBlock inline width="52px" height={10} />
        <SkeletonBlock inline width="64px" height={10} />
        <SkeletonBlock inline width="44px" height={10} />
        <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{pt ? 'carregando' : 'loading'}</span>
      </span>
    )
  }
  const one = singular && sessions === 1
  const word = pt ? (one ? 'sessão' : 'sessões') : (one ? 'session' : 'sessions')
  return (
    <>
      <span><strong style={{ color: 'var(--text-secondary)', fontWeight: 700 }}>{sessions.toLocaleString()}</strong> {word}</span>
      <span style={{ opacity: 0.35 }}>·</span>
      <span style={{ color: 'var(--anthropic-orange)', fontWeight: 600 }} title={costTitle}>{costText}</span>
      <span style={{ opacity: 0.35 }}>·</span>
      <span title={tokensTitle}><strong style={{ color: 'var(--text-secondary)', fontWeight: 700 }}>{fmt(tokens)}</strong> tok</span>
    </>
  )
}
