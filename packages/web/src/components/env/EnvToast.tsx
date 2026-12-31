/** DOCKER.AMBIENTES S5 — the three environment notices' own colour, icon and buttons inside the app's toast. */
import { Box, Check, Info } from 'lucide-react'
import { chooseEnv, fetchCleanup, openEnvDialog, type Lang } from '../../lib/dockerEnv'
import { useIsMobile } from '../../hooks/useIsMobile'
import { declineDocker } from './DockerEnv'

/** What these toasts read of the app's notification. */
interface Note { code?: string; meta?: Record<string, unknown> }

export function envToastStyle(n: Pick<Note, 'code'>): { color: string; Icon: typeof Box } | null {
  switch (n.code) {
    case 'env.docker_found': return { color: 'var(--accent-cyan)', Icon: Box }
    case 'env.docker_declined': return { color: 'var(--text-tertiary)', Icon: Info }
    case 'env.cleaned': return { color: 'var(--accent-green)', Icon: Check }
    default: return null
  }
}

export function EnvToastActions({ note: n, lang, done }: { note: Note; lang: Lang; done: () => void }) {
  const mobile = useIsMobile(), pt = lang === 'pt'
  const act = (label: string, run: () => void, o: { primary?: boolean; write?: boolean } = {}) => (
    <button key={label} type="button" data-agx-write={o.write ? true : undefined} onClick={e => { e.stopPropagation(); run(); done() }} style={{
      padding: '4px 8px', minHeight: mobile ? 44 : undefined, borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 11, fontWeight: o.primary ? 700 : 400,
      border: `1px solid ${o.primary ? 'var(--anthropic-orange)' : 'var(--border)'}`, background: 'transparent', color: o.primary ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
    }}>{label}</button>
  )
  const buttons = n.code === 'env.docker_found' ? [
    act(pt ? 'Escolher onde usar' : 'Choose where', () => { const open = /^\/sessions\/([^/]+)/.exec(window.location.pathname)?.[1]; openEnvDialog({ kind: 'scope', ...(open ? { session: decodeURIComponent(open) } : {}) }) }, { primary: true }),
    act(pt ? 'Agora não' : 'Not now', () => { void declineDocker(pt) }, { write: true }),
  ] : n.code === 'env.docker_declined' ? [act(pt ? 'Desfazer' : 'Undo', () => { void chooseEnv('inherit', 'all') }, { write: true })]
    : n.code === 'env.cleaned' && typeof n.meta?.session === 'string' ? [act(pt ? 'Ver relatório' : 'View report', () => { void fetchCleanup(String(n.meta!.session), String(n.meta!.record ?? '')).then(c => { if (c) openEnvDialog({ kind: 'report', cleanup: c }) }) })]
      : null
  return buttons && <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>{buttons}</div>
}
