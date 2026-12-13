/**
 * cloud/tunnel/boot.ts — starts the tunnel supervisor inside the agentop service. Off unless the machine is
 * paired AND the person turned remote access on (`agentop cloud tunnel on`); `AGENTISTICS_CLOUD_TUNNEL=0`
 * keeps it from even looking. Never takes the service down: whatever fails here is logged once.
 */
import { version } from '../../../../../package.json'
import { installTunnelSupervisor, loopbackApi, loopbackStream, TunnelSupervisor, type SupervisorDeps } from './service'

/** The stores arrive from the caller: this module imports no writer, so the delivery guard's helper ceiling stays shut. */
export type CloudTunnelDeps = {
  port: number
  store: SupervisorDeps['store']
  readRemoteAccess: () => Promise<boolean>
  setRemoteAccess: (on: boolean) => Promise<void>
  /** `board.changed {rev}`: wakes the board sync loop (U8, 05-board-sync §3.3). */
  onBoardChanged?: (rev: number) => void
}

export function startCloudTunnel(deps: CloudTunnelDeps, log: (line: string) => void = console.log): void {
  if (process.env.AGENTISTICS_CLOUD_TUNNEL === '0') return
  try {
    const base = `http://127.0.0.1:${deps.port}`
    const s = new TunnelSupervisor({
      store: deps.store,
      prefs: {
        enabled: deps.readRemoteAccess,
        set: deps.setRemoteAccess,
      },
      local: loopbackApi(base),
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
