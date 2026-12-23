/**
 * Settings → Backup's destination (PV.9d): Automatic / Cloud / This disk only — the SAME `backup.toCloud`
 * as Settings → Cloud's switch — and what GitHub is while Cloud is active. Absent where Cloud is not set up.
 */
import { useIsMobile } from '../../hooks/useIsMobile'
import { setDestination, useCloud } from '../../lib/cloudStore'
import { cloudLaunched } from '../../lib/cloudLaunch'
import {
  backupOffered, bytesText, currentDestination, DESTINATIONS, destinationDisabled, destinationLabel, githubIdle, planName, scheduleText,
  type CloudStatus, type ToCloud,
} from '../../lib/cloudView'
import { Card } from './CloudSettings'

function describe(v: ToCloud, s: CloudStatus, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  if (v === 'auto') return pt
    ? 'Cloud quando você está conectado; sem Cloud, GitHub (se configurado); sempre uma cópia no disco.'
    : 'Cloud while you are signed in; without Cloud, GitHub (if configured); always a copy on this disk.'
  if (v === 'off') return pt ? 'Nada sai deste computador para a Cloud. Equivale a agentop backup --to disk.' : 'Nothing leaves this computer for Cloud. Same as agentop backup --to disk.'
  if (s.connected && !backupOffered(s)) return pt ? 'Esta conta não oferece backup na Cloud.' : 'This account does not offer Cloud backup.'
  if (!s.connected) return pt ? 'Entre na Cloud para usar este destino.' : 'Sign in to Cloud to use this destination.'
  const plan = s.plan && s.plan.usedBytes !== null
    ? `${planName(s.plan.id)} · ${bytesText(s.plan.usedBytes, lang)} ${pt ? 'de' : 'of'} ${bytesText(s.plan.quotaBytes, lang)} · ` : ''
  return `${plan}${scheduleText(s, lang)}.`
}

export function BackupDestination({ lang }: { lang: 'pt' | 'en' }) {
  const { status } = useCloud()
  const isMobile = useIsMobile()
  const pt = lang === 'pt'
  if (!cloudLaunched() || !status || !status.configured) return null
  const value = status.backup.toCloud

  return <div data-backup-destination>
    <Card title={pt ? 'Destino dos backups agendados' : 'Where scheduled backups go'} testId="destination">
      <div role="radiogroup" aria-label={pt ? 'Destino' : 'Destination'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {DESTINATIONS.map((v) => {
          const checked = value === v
          const disabled = destinationDisabled(v, status)
          return (
            <button data-agx-write key={v} type="button" role="radio" aria-checked={checked} disabled={disabled} data-destination={v}
              onClick={() => { if (!checked) void setDestination(v) }}
              style={{
                display: 'flex', gap: 11, alignItems: 'flex-start', textAlign: 'left', width: '100%', minHeight: isMobile ? 44 : undefined,
                padding: '10px 13px', borderRadius: 8, cursor: disabled ? 'default' : 'pointer', fontFamily: 'inherit', opacity: disabled ? 0.55 : 1,
                border: `1px solid ${checked ? 'color-mix(in srgb, var(--anthropic-orange) 55%, transparent)' : 'var(--border)'}`,
                background: checked ? 'color-mix(in srgb, var(--anthropic-orange) 10%, transparent)' : 'transparent',
              }}>
              <span aria-hidden style={{ width: 14, height: 14, borderRadius: '50%', flexShrink: 0, marginTop: 2, border: `2px solid ${checked ? 'var(--anthropic-orange)' : 'var(--text-tertiary)'}`, background: checked ? 'radial-gradient(circle, var(--anthropic-orange) 40%, transparent 45%)' : 'transparent' }} />
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13, fontWeight: 650, color: 'var(--text-primary)' }}>
                  {destinationLabel(v, lang)}
                  {v === 'auto' && <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--anthropic-orange)' }}>{pt ? 'recomendado' : 'recommended'}</span>}
                </span>
                <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>{describe(v, status, lang)}</span>
              </span>
            </button>
          )
        })}
      </div>
      <div data-current-destination style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 10 }}>
        {pt ? 'Atual: ' : 'Now: '}{currentDestination(status, lang)}
      </div>
    </Card>

    {status.backup.githubRepo && githubIdle(status) && (
      <Card title="GitHub" testId="github-idle"
        aside={<span style={{ fontSize: 11, fontWeight: 600, border: '1px solid var(--border)', borderRadius: 999, padding: '3px 10px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{pt ? 'usado só sem Cloud' : 'used only without Cloud'}</span>}>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6, overflowWrap: 'anywhere' }}>
          <code>{status.backup.githubRepo}</code>{pt ? ' · chave guardada, nada apagado' : ' · token kept, nothing deleted'}
          <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
            {pt ? 'Usado só sem Cloud — hoje parado. Os backups antigos continuam restauráveis abaixo e com agentop restore cloud.' : 'Used only without Cloud — idle today. Older backups can still be restored below, and with agentop restore cloud.'}
          </div>
        </div>
      </Card>
    )}
  </div>
}
