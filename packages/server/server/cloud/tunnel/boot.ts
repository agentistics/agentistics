/**
 * cloud/tunnel/boot.ts — starts the tunnel supervisor inside the agentop service. Off unless the machine is
 * paired AND the person turned remote access on (`agentop cloud tunnel on`); `AGENTISTICS_CLOUD_TUNNEL=0`
 * keeps it from even looking. Never takes the service down: whatever fails here is logged once.
 */
import { version } from '../../../../../package.json'
import { installTunnelSupervisor, loopbackApi, loopbackStream, TunnelSupervisor, type SupervisorDeps } from './service'
import { createRemoteOpener } from './remote-open'
import type { CapacityInput } from './wire'

/** The stores arrive from the caller: this module imports no writer, so the delivery guard's helper ceiling stays shut. */
export type CloudTunnelDeps = {
  port: number
  store: SupervisorDeps['store']
  readRemoteAccess: () => Promise<boolean>
  setRemoteAccess: (on: boolean) => Promise<void>
  /** D2: "Accept sessions requested from afar" — kept on this machine, OFF unless the person turned it on here. */
  readRemoteSessions: () => Promise<boolean>
  /** `board.changed {rev}`: wakes the board sync loop (U8, 05-board-sync §3.3). */
  onBoardChanged?: (rev: number) => void
  /** The spawn budget (sessions/memory-probe), handed in by the caller so this module imports no raw-writer helper. */
  readSpawnBudget: () => Promise<{ budget: { max: number; used: number } } | null>
}

export function startCloudTunnel(deps: CloudTunnelDeps, log: (line: string) => void = console.log): void {
  if (process.env.AGENTISTICS_CLOUD_TUNNEL === '0') return
  try {
    const base = `http://127.0.0.1:${deps.port}`
    const local = loopbackApi(base)
    const harnessIds = async (): Promise<string[]> => {
      const r = await local.fetch('GET', '/api/fleet/new', {}, undefined).catch(() => null)
      try { return ((JSON.parse(new TextDecoder().decode(r?.body)) as { harnesses?: { id?: unknown; installed?: unknown }[] }).harnesses ?? []).filter((h) => typeof h.id === 'string' && h.installed !== false && /^[a-z0-9][a-z0-9-]{0,31}$/.test(h.id as string)).map((h) => h.id as string) } catch { return [] }
    }
    const capacity = async (): Promise<CapacityInput | null> => {
      const b = await deps.readSpawnBudget().catch(() => null)
      if (!b) return null
      return {
        slotsTotal: b.budget.max, slotsUsed: b.budget.used, queueDepth: 0, oldestWaitS: 0, basis: 'ram', measuredAt: new Date().toISOString(),
        harnesses: await harnessIds(), remoteSessions: await deps.readRemoteSessions(),
      }
    }
    const s = new TunnelSupervisor({
      store: deps.store,
      prefs: {
        enabled: deps.readRemoteAccess,
        set: deps.setRemoteAccess,
      },
      local,
      openSession: createRemoteOpener({ local, log }),
      remoteSessions: deps.readRemoteSessions,
      capacity,
      stream: loopbackStream(base),
      agent: `agentop/${version}`,
      ...(deps.onBoardChanged ? { onBoardChanged: deps.onBoardChanged } : {}),
    })
    installTunnelSupervisor(s)
    s.start()
  } catch (e) {
    log(`[cloud-tunnel] not started: ${e instanceof Error ? e.message : String(e)}`)
  }
}
