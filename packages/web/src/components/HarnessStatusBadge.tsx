import { AlertCircle, CircleDot } from 'lucide-react'
import type { HarnessChatStatus } from '../hooks/useChatHarnesses'
import { Pill } from './Pill'

/** The one state chip of an assistant: installed · vX / update available / needs sign-in / not installed / not verified. */
export function HarnessStatusBadge({ h, pt = false }: { h: HarnessChatStatus; pt?: boolean }) {
  if (h.installUnverified) return <Pill tone="muted">{pt ? 'instalação não verificada' : 'install not verified'}</Pill>
  if (h.updateAvailable) {
    const label = pt ? 'Atualização disponível' : 'Update available'
    // "v0.9.2 → v0.10.0" when the server states the target; only what you are on when it does not (never a guessed number).
    const range = h.version ? (h.latestVersion ? `v${h.version} → v${h.latestVersion}` : `v${h.version}`) : ''
    return <Pill tone="warn">{range ? `${label} · ${range}` : label}</Pill>
  }
  if (h.ready || (h.installed && h.authKnown === false)) {
    return (
      <Pill tone="ok">
        <CircleDot size={10} />
        {h.version ? `${pt ? 'Instalado' : 'Installed'} · v${h.version}` : (pt ? 'Instalado' : 'Installed')}
      </Pill>
    )
  }
  if (!h.installed) {
    return (
      <Pill tone="muted">
        <AlertCircle size={10} />
        {pt ? 'Não instalado' : 'Not installed'}
      </Pill>
    )
  }
  return (
    <Pill tone="warn">
      <AlertCircle size={10} />
      {pt ? 'Precisa entrar na conta' : 'Needs sign-in'}{h.version ? ` · v${h.version}` : ''}
    </Pill>
  )
}
