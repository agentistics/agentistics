/** What the client knows about this machine. Everything with a side effect (clock, random, disk, vault) is injected. */
import type { BoardPerson, SessionRef } from './wire'

export interface KnownSession {
  /** The local managed session id. */
  id: string
  conversationId?: string
  title?: string
  harness?: string
}

export interface ClientContext {
  /** This pairing's machineId (ids this machine ever had are in the sidecar). */
  machineId: string
  userId: string
  /** The person's personal workspace: `legacy-` ids travel unchanged. */
  personal: boolean
  people: BoardPerson[]
  sessions: KnownSession[]
  /** Vault scrubber for every text field (§2.4); `vault://name` passes. */
  scrub: (text: string) => string
  /** 10 hex characters, for re-minted ids. */
  randomHex: () => string
  /** `^[A-Za-z0-9_-]{16,64}$`. */
  newBatchId: () => string
  /** Size of a local attachment path, when known. */
  attachmentSize?: (path: string) => number | undefined
  /** `hh:mm` of an ISO time (default UTC). */
  clock?: (iso: string) => string
}

export const hhmm = (ctx: Pick<ClientContext, 'clock'>, iso: string): string => ctx.clock?.(iso) ?? iso.slice(11, 16)

export const personName = (ctx: Pick<ClientContext, 'people'>, userId: string): string | undefined =>
  ctx.people.find((p) => p.userId === userId)?.name

/** A local session by its id, conversation id or title (§2.3). */
export function findSession(ctx: Pick<ClientContext, 'sessions'>, text: string): KnownSession | undefined {
  return (
    ctx.sessions.find((s) => s.id === text || s.conversationId === text) ?? ctx.sessions.find((s) => s.title === text)
  )
}

export function sessionRefOf(ctx: Pick<ClientContext, 'machineId' | 'sessions'>, sessionId: string): SessionRef {
  const known = findSession(ctx, sessionId)
  const id = known?.id ?? sessionId
  return { machineId: ctx.machineId, ref: id, ...(known?.conversationId ? { conversationId: known.conversationId } : {}) }
}
