/**
 * SessionTeams — how a leader's team and the leaderless rows are drawn, shared by the sessions sidebar
 * and the Home cards so the two cannot drift apart.
 */
import { useCallback, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import { hasLeaderTitle, sessionDisplayTitle } from '../../lib/sessionDisplayTitle'
import { sessionIdentityKey } from '../../lib/sessionIdentity'
import { getSessionRole, useSessionRoles } from '../../lib/sessionRoles'

/** The one answer to "is this row a leader": the role set on it, else the title convention. */
export function useIsLeaderRow(): (r: ControlSession) => boolean {
  const roles = useSessionRoles()
  return useCallback(
    (r: ControlSession) => (getSessionRole(sessionIdentityKey(r)) ?? (hasLeaderTitle(r.title) ? 'leader' : undefined)) === 'leader',
    [roles], // eslint-disable-line react-hooks/exhaustive-deps
  )
}

export function SessionTeamCard({ teamKey, leaderTitle, pt, tap, context, folded, hasTeam, showMembers, onToggle, renderLeader, children }: {
  teamKey: string
  leaderTitle: string
  pt: boolean
  tap?: number | undefined
  /** The leader is only here because of its members: dimmed. */
  context: boolean
  folded: boolean
  hasTeam: boolean
  showMembers: boolean
  /** Absent = nothing to fold (the leaders-only list), so no chevron at all. */
  onToggle?: (() => void) | undefined
  renderLeader: (leading: ReactNode) => ReactNode
  children: ReactNode
}) {
  const title = sessionDisplayTitle(leaderTitle)
  const leading = onToggle && (
    <button
      type="button"
      data-team-fold
      aria-expanded={!folded}
      aria-label={folded
        ? (pt ? `Mostrar a equipe de ${title}` : `Show ${title}'s team`)
        : (pt ? `Esconder a equipe de ${title}` : `Hide ${title}'s team`)}
      disabled={!hasTeam}
      onClick={onToggle}
      style={{
        visibility: hasTeam ? 'visible' : 'hidden',
        // Top-aligned at the row's own height, so it stays level with the crown / first
        // title line when the title wraps over several lines.
        alignSelf: 'flex-start', width: tap ?? 24, height: tap ?? 34, flexShrink: 0, border: 'none', background: 'transparent',
        color: 'var(--text-tertiary)', borderRadius: 6, cursor: 'pointer', padding: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <ChevronDown size={14} style={{ transform: folded ? 'rotate(-90deg)' : 'none', transition: 'transform 0.15s' }} />
    </button>
  )
  return (
    <div data-team={teamKey} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 4 }}>
      <div data-team-leader-context={context ? '' : undefined} style={context ? { opacity: 0.5 } : undefined}>
        {renderLeader(leading || undefined)}
      </div>
      {showMembers && (
        <div data-team-members style={{ display: 'flex', flexDirection: 'column', marginLeft: 13, paddingLeft: 10, borderLeft: '1px solid var(--border)' }}>
          {children}
        </div>
      )}
    </div>
  )
}

export const teamSectionHeading: CSSProperties = {
  padding: '10px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase',
  color: 'var(--text-tertiary)',
}

/** "Sem líder": padded by a team card's border + padding (1 + 4), so the columns line up with the cards. */
export function LooseSessions({ pt, children }: { pt: boolean; children: ReactNode }) {
  return (
    <div data-team-loose style={{ padding: '0 5px' }}>
      <div style={teamSectionHeading}>{pt ? 'Sem líder' : 'No leader'}</div>
      {children}
    </div>
  )
}
