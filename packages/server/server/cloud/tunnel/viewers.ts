/**
 * cloud/tunnel/viewers.ts — the approved-viewer set: the machine's own gate (E12).
 *
 * A browser or phone is accepted through the tunnel only if its key is in THIS file, which only a
 * local act writes (`add`, called by the approval flow on this computer — V1V.7). There is no
 * network path into it: nothing the Cloud sends can add or change an entry, and the Cloud's own
 * directory of viewers is advisory. Sealed by the vault (`cloud-viewers`), like the other Cloud
 * records; a file that exists and cannot be opened is a refusal, never an empty set.
 */
import { cloudPurpose, cloudSealedName } from '../../data-dir'
import type { SealedStore } from '../identity'

export const VIEWERS_FILE = cloudSealedName('viewers')
const PURPOSE = cloudPurpose('viewers')
export const MAX_APPROVED_VIEWERS = 32

/** `read`: look only. `interact`: also write a composer, answer, stop, open a session. */
export type ViewerScope = 'read' | 'interact'

export interface ApprovedViewer {
  viewerId: string
  /** The Cloud person the viewer belongs to; a viewer of anyone but the machine's owner is refused. */
  userId: string
  /** X25519 SPKI base64: the PIN the handshake is opened against. */
  publicKey: string
  scope: ViewerScope
  label: string
  approvedAt: string
}

interface Stored { version: 1; viewers: ApprovedViewer[] }

const ID = /^[A-Za-z0-9_-]{1,64}$/
const valid = (v: unknown): v is ApprovedViewer => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.viewerId === 'string' && ID.test(o.viewerId) && typeof o.userId === 'string' && ID.test(o.userId)
    && typeof o.publicKey === 'string' && o.publicKey.length > 20 && o.publicKey.length < 200
    && (o.scope === 'read' || o.scope === 'interact') && typeof o.label === 'string' && typeof o.approvedAt === 'string'
}

export class ViewerStoreError extends Error {
  override readonly name = 'ViewerStoreError'
}

export class ViewerStore {
  private cache: ApprovedViewer[] | null = null
  private chain: Promise<unknown> = Promise.resolve()
  constructor(private readonly store: SealedStore) {}

  private async load(): Promise<ApprovedViewer[]> {
    if (this.cache) return this.cache
    const bytes = await this.store.read(VIEWERS_FILE, PURPOSE)
    if (bytes === null) return (this.cache = [])
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Stored
      if (parsed?.version !== 1 || !Array.isArray(parsed.viewers) || !parsed.viewers.every(valid)) throw new Error('shape')
      return (this.cache = parsed.viewers)
    } catch {
      throw new ViewerStoreError(`${VIEWERS_FILE} is damaged and was left as it is. Remote access stays closed until it is removed and viewers are approved again.`)
    } finally { bytes.fill(0) }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => {})
    return run
  }

  async list(): Promise<ApprovedViewer[]> { return [...(await this.load())] }
  async get(viewerId: string): Promise<ApprovedViewer | null> { return (await this.load()).find((v) => v.viewerId === viewerId) ?? null }

  private async save(viewers: ApprovedViewer[]): Promise<void> {
    await this.store.write(VIEWERS_FILE, PURPOSE, new TextEncoder().encode(JSON.stringify({ version: 1, viewers } satisfies Stored)))
    this.cache = viewers
  }

  /** LOCAL ACT ONLY. Replaces an entry with the same viewer id (a changed key is a new approval). */
  add(viewer: ApprovedViewer): Promise<void> {
    if (!valid(viewer)) throw new ViewerStoreError('invalid viewer')
    return this.serial(async () => {
      const rest = (await this.load()).filter((v) => v.viewerId !== viewer.viewerId)
      if (rest.length >= MAX_APPROVED_VIEWERS) throw new ViewerStoreError('too many approved viewers')
      await this.save([...rest, viewer])
    })
  }

  remove(viewerId: string): Promise<boolean> {
    return this.serial(async () => {
      const all = await this.load()
      const rest = all.filter((v) => v.viewerId !== viewerId)
      if (rest.length === all.length) return false
      await this.save(rest)
      return true
    })
  }
}
