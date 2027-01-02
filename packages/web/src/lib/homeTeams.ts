/**
 * homeTeams.ts — the sidebar's leader/team hierarchy over the rows of ONE Home card.
 *
 * Nothing here is a second rule: `buildTeams` groups, `filterTeamsByMatch` keeps only the card's rows
 * (a leader that is not in the card stays as dimmed CONTEXT, exactly as under the sidebar's Status
 * filter) and `dedupeEnded` keeps one ended session as one row.
 */
import { filterTeamsByMatch, sessionIdentityKey } from '@agentistics/core'
import { buildTeams, dedupeEnded, type Team, type TeamRow } from './asideTabs'

export function homeTeams<R extends TeamRow>(all: readonly R[], shown: readonly R[], isLeader: (r: R) => boolean): {
  teams: (Team<R> & { leaderContext: boolean })[]
  loose: R[]
} {
  const order = new Map(shown.map((r, i) => [r.id, i] as const))
  const taken = new Set(shown.map(sessionIdentityKey))
  const context = dedupeEnded(all).filter(r => isLeader(r) && !order.has(r.id) && !taken.has(sessionIdentityKey(r)))
  const built = buildTeams([...shown, ...context], { isLeader, pinned: () => false, keyOf: sessionIdentityKey })
  // A card is ordered by urgency or recency: a team sits where its first row of THIS card sits.
  const first = (t: Team<R>) => Math.min(...[t.leader, ...t.members].map(r => order.get(r.id) ?? Infinity))
  const teams = filterTeamsByMatch(built.teams, r => order.has(r.id)).sort((a, b) => first(a) - first(b))
  return { teams, loose: built.loose.filter(r => order.has(r.id)) }
}
