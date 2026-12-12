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
  /** `hh:mm` of an ISO time. INJECT the machine's local zone (§2.2 rule 4); the UTC default only serves tests. */
  clock?: (iso: string) => string
  /** Ids the engine links to a pedido (§2.2 N1). Read at EVERY projection: a card the engine files after the load is marked too. */
  engineLinked?: () => ReadonlySet<string>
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

const two = (n: number): string => String(n).padStart(2, '0')

/** `hh:mm` on THE MACHINE'S LOCAL clock (§2.2 rule 4; the process zone, `TZ`). The composition root injects this as `ctx.clock`. */
export const localHhmm = (iso: string): string => {
  const d = new Date(iso)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}
