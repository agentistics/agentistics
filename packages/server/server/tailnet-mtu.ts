/**
 * tailnet-mtu.ts — can this machine answer a phone or another computer over Tailscale at all?
 *
 * ## The defect this names (TAILNET.REMOTO, measured 2026-12-23 on the owner's WSL)
 *
 * "I can't open the app over Tailscale from any other device, every week." The server was not
 * involved: a plain `python3 -m http.server` on the same address showed the same thing. From the Windows
 * peer a 3-byte file arrived at once, and a 270 KB one sent its headers and then nothing, until
 * the 15 s timeout. Every Tailscale packet is a WireGuard UDP datagram that carries an inner packet up to
 * the size of `tailscale0` (1280), plus about 60 bytes of IPv4 + UDP + WireGuard header. WSL's `eth0` had
 * come up with an MTU of 1280 too, so every full-size inner packet became a 1340-byte datagram the
 * kernel had to FRAGMENT (`IpFragCreates` went up by 14 during one transfer), and the fragments never
 * crossed WSL's NAT to the host. Small packets (the TCP handshake, a short reply, the response
 * HEADERS) fit and got through. Large ones (any real page) did not. So the connection opened and then hung.
 * Proven by the inverse: the same server with its TCP segment size clamped to 1100 delivered the
 * same 270 KB in 40 ms with zero fragments.
 *
 * WSL sets `eth0`'s MTU when the VM boots, so the fault comes and goes with WSL restarts and the
 * state of the host's network at that moment. That is why it "breaks every week" and seems to fix
 * itself in between.
 *
 * ## What this module does
 *
 * It does not change anything: both fixes need root on the person's machine. It READS three numbers
 * and, when they prove the condition, the health panel says in words why other devices cannot load
 * the app and gives the line that fixes it. `analyzeTailnetMtu` is PURE, and `readTailnetMtuFacts` is the IO.
 * Only WSL is judged, because WSL is the only place the fragment loss was measured. On another
 * Linux host the fragments usually pass, so a warning there would be a guess.
 */
import type { HealthIssue } from '@agentistics/core'

/** IPv4 outer header (20) + UDP (8) + WireGuard data header and tag (32). */
export const WIREGUARD_IPV4_OVERHEAD = 60

export interface TailnetMtuFacts {
  /** Running inside WSL (`/proc/sys/kernel/osrelease` names microsoft). */
  wsl: boolean
  /** MTU of `tailscale0`, or null when Tailscale has no interface here. */
  tunMtu: number | null
  /** The interface the default route leaves through, and its MTU. */
  uplink: { name: string; mtu: number } | null
}

/** PURE. Pushes one warning when a full-size Tailscale packet may not leave this machine whole. */
export function analyzeTailnetMtu(f: TailnetMtuFacts, issues: HealthIssue[]): void {
  if (!f.wsl || f.tunMtu === null || !f.uplink) return
  const needed = f.tunMtu + WIREGUARD_IPV4_OVERHEAD
  if (f.uplink.mtu >= needed) return
  const { name, mtu } = f.uplink
  const clamp = mtu - WIREGUARD_IPV4_OVERHEAD
  issues.push({
    id: 'tailnet-mtu-fragments',
    severity: 'warning',
    title: 'Other devices may not be able to open the app over Tailscale',
    description:
      `WSL's network card (${name}) is set to ${mtu}-byte packets, and Tailscale needs ${needed} to send a full one. ` +
      'Big answers (a whole page) may be getting lost on the way, so a phone or another computer may connect, ' +
      'receive the first bytes and then wait forever. On this computer the app keeps working, because it does not go through Tailscale.',
    guide:
      'Run these in the Linux terminal (the WSL one, not PowerShell). They need your Linux password (sudo).\n' +
      `1) Quick fix, only until WSL restarts: sudo ip link set dev ${name} mtu 1500\n` +
      `2) Lasting fix: add the line TS_DEBUG_MTU=${clamp} to the file /etc/default/tailscaled ` +
      '(for example: sudo nano /etc/default/tailscaled), then run: sudo systemctl restart tailscaled\n' +
      'WSL picks the small size again on every start, which is why the problem comes and goes.',
    pt: {
      title: 'Outros aparelhos podem não conseguir abrir o app pelo Tailscale',
      description:
        `A placa de rede do WSL (${name}) está com pacotes de ${mtu} bytes, e o Tailscale precisa de ${needed} para mandar um pacote cheio. ` +
        'Respostas grandes (uma página inteira) podem estar se perdendo no caminho, e por isso o celular ou outro computador pode conectar, ' +
        'receber os primeiros bytes e ficar esperando para sempre. Neste computador o app continua funcionando, porque ele não passa pelo Tailscale.',
      guide:
        'Rode no terminal do Linux (o do WSL, não o PowerShell). Eles pedem a sua senha do Linux (sudo).\n' +
        `1) Conserto rápido, só até o WSL reiniciar: sudo ip link set dev ${name} mtu 1500\n` +
        `2) Conserto duradouro: acrescente a linha TS_DEBUG_MTU=${clamp} no arquivo /etc/default/tailscaled ` +
        '(por exemplo: sudo nano /etc/default/tailscaled) e rode: sudo systemctl restart tailscaled\n' +
        'O WSL volta ao tamanho pequeno a cada início, por isso o problema vai e volta.',
    },
  })
}

/** The device of the IPv4 default route, read from /proc/net/route. PURE. */
export function defaultRouteDevice(procNetRoute: string): string | null {
  for (const line of procNetRoute.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/)
    // Iface Destination Gateway Flags … Mask: the default route has destination and mask 0.
    if (cols.length >= 8 && cols[1] === '00000000' && cols[7] === '00000000') return cols[0] ?? null
  }
  return null
}

/** What the probe reads from the machine; a test passes its own. */
export interface TailnetMtuIo {
  platform: string
  readFile(path: string): Promise<string>
}

/** The whole probe is a handful of local reads; past this it answers "nothing to judge". */
export const TAILNET_PROBE_DEADLINE_MS = 1500

const INCONCLUSIVE: TailnetMtuFacts = { wsl: false, tunMtu: null, uplink: null }

async function readInt(io: TailnetMtuIo, path: string): Promise<number | null> {
  try {
    const n = Number.parseInt((await io.readFile(path)).trim(), 10)
    return Number.isFinite(n) && n > 0 ? n : null
  } catch { return null }
}

async function probe(io: TailnetMtuIo): Promise<TailnetMtuFacts> {
  if (io.platform !== 'linux') return INCONCLUSIVE
  let wsl = false
  try { wsl = /microsoft/i.test(await io.readFile('/proc/sys/kernel/osrelease')) } catch { /* not WSL */ }
  // Only WSL is judged: elsewhere nothing else is read.
  if (!wsl) return INCONCLUSIVE
  const tunMtu = await readInt(io, '/sys/class/net/tailscale0/mtu')
  let uplink: TailnetMtuFacts['uplink'] = null
  try {
    const dev = defaultRouteDevice(await io.readFile('/proc/net/route'))
    // A device name is used in a path, so only accept what an interface name can be.
    if (dev && /^[\w.-]{1,15}$/.test(dev)) {
      const mtu = await readInt(io, `/sys/class/net/${dev}/mtu`)
      if (mtu !== null) uplink = { name: dev, mtu }
    }
  } catch { /* no route table */ }
  return { wsl, tunMtu, uplink }
}

/**
 * IO. Every failure reads as "nothing to judge", never as a fault, and a read that never answers is
 * abandoned at the deadline: the health cache holds this promise, so a pending one would hold every check after it.
 */
export async function readTailnetMtuFacts(io: TailnetMtuIo, deadlineMs: number = TAILNET_PROBE_DEADLINE_MS): Promise<TailnetMtuFacts> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<TailnetMtuFacts>(resolve => { timer = setTimeout(() => resolve(INCONCLUSIVE), deadlineMs) })
  try { return await Promise.race([probe(io), late]) } catch { return INCONCLUSIVE } finally { clearTimeout(timer) }
}
