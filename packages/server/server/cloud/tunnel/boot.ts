/**
 * cloud/tunnel/boot.ts — starts the tunnel supervisor inside the agentop service. Off unless the machine is
 * paired AND the person turned remote access on (`agentop cloud tunnel on`); `AGENTISTICS_CLOUD_TUNNEL=0`
 * keeps it from even looking. Never takes the service down: whatever fails here is logged once.
 */
import { version } from '../../../../../package.json'
import { PORT } from '../../config'
import { readPreferences, updatePreferences } from '../../preferences'
import { cloudSealedStore } from '../../vault/ops'
import { installTunnelSupervisor, loopbackApi, loopbackStream, TunnelSupervisor } from './service'

export function startCloudTunnel(log: (line: string) => void = console.log): void {
  if (process.env.AGENTISTICS_CLOUD_TUNNEL === '0') return
  try {
    const base = `http://127.0.0.1:${PORT}`
    const s = new TunnelSupervisor({
      store: cloudSealedStore(),
      prefs: {
        enabled: async () => (await readPreferences()).cloud?.remoteAccess === true,
        set: async (on) => { await updatePreferences((p) => ({ cloud: { ...p.cloud, remoteAccess: on } })) },
      },
      local: loopbackApi(base),
      stream: loopbackStream(base),
      agent: `agentop/${version}`,
    })
    installTunnelSupervisor(s)
    s.start()
  } catch (e) {
    log(`[cloud-tunnel] not started: ${e instanceof Error ? e.message : String(e)}`)
  }
}
