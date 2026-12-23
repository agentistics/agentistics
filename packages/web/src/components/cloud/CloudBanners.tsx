/**
 * The Cloud's standing notices at the top of a page (PV.9d, spec §7.4–7.8): the 24 words, a second computer
 * waiting for its key, a full Cloud, the one-time GitHub migration, "this computer left" and a new computer.
 * Which ones, and in what order, is `banners()`; putting one away is the person's choice, kept with their others.
 */
import type { ReactNode } from 'react'
import { AlertTriangle, Cloud, KeyRound, Monitor } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useIsMobile } from '../../hooks/useIsMobile'
import { cloudNoticesStore, openCloudDialog, startSignIn, useCloud, useCloudNotices } from '../../lib/cloudStore'
import { banners, bytesText, newComputers, OS_LABEL, planName, recoveryUntil, retentionText, type CloudBannerKind } from '../../lib/cloudView'

export function Banner({ kind, tone, icon, title, text, actions }: {
  /** `machine`: the hosted Cloud's own state of the person's machine (cloudSlot.PageBanner). */
  kind: CloudBannerKind | 'machine'; tone: string; icon: ReactNode; title: string; text: string
  actions: { write?: boolean; label: string; onClick?: () => void; href?: string; primary?: boolean }[]
}) {
  const isMobile = useIsMobile()
  return (
    <div role="status" data-cloud-banner={kind} style={{
      display: 'flex', alignItems: isMobile ? 'stretch' : 'center', flexDirection: isMobile ? 'column' : 'row', gap: 10, marginBottom: 12,
      padding: '10px 13px', borderRadius: 10, background: `color-mix(in srgb, ${tone} 9%, transparent)`,
      border: `1px solid color-mix(in srgb, ${tone} 30%, transparent)`,
    }}>
      <div style={{ display: 'flex', gap: 10, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
        <span aria-hidden style={{ color: tone, display: 'inline-flex', marginTop: 2, flexShrink: 0 }}>{icon}</span>
        <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>{title}</strong> {text}
        </p>
      </div>
      {actions.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {actions.map((a) => {
            const style = {
              minHeight: isMobile ? 44 : 30, padding: '0 12px', flex: isMobile ? 1 : undefined, borderRadius: 7, fontSize: 12, fontWeight: 600,
              cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none',
              border: a.primary ? 'none' : '1px solid var(--border)', background: a.primary ? 'var(--anthropic-orange)' : 'transparent',
              color: a.primary ? '#111' : 'var(--text-secondary)',
            } as const
            return a.href
              ? <a key={a.label} href={a.href} target="_blank" rel="noreferrer noopener" style={style}>{a.label}</a>
              : <button data-agx-write={a.write ? true : undefined} key={a.label} type="button" onClick={a.onClick} style={style}>{a.label}</button>
          })}
        </div>
      )}
    </div>
  )
}

export function CloudBanners({ lang }: { lang: 'pt' | 'en' }) {
  const { status } = useCloud()
  const notices = useCloudNotices()
  const navigate = useNavigate()
  const pt = lang === 'pt'
  const list = banners(status, notices, Date.now())
  if (!status || list.length === 0) return null
  const plan = status.plan
  const repo = status.backup.githubRepo
  const next = repo
    ? (pt ? `Os próximos backups voltam para o GitHub (${repo}).` : `Next backups go to GitHub (${repo}) again.`)
    : pt ? 'Os próximos backups ficam só no disco.' : 'Next backups stay on this disk only.'

  return <div data-cloud-banners>
    {list.map((kind) => {
      switch (kind) {
        case 'recovery': {
          const until = recoveryUntil(status, Date.now())
          const when = until ? new Date(until).toLocaleString(pt ? 'pt-BR' : 'en', { dateStyle: 'short', timeStyle: 'short' }) : ''
          return <Banner key={kind} kind={kind} tone="#f59e0b" icon={<AlertTriangle size={16} />}
            title={pt ? 'Alguém pediu para recuperar esta conta.' : 'Someone asked to recover this account.'}
            text={pt
              ? `O pedido passa a valer em ${when}, e nessa hora os computadores conectados precisam entrar de novo. Não foi você? Abra sua conta e use "Não fui eu".`
              : `The request takes effect on ${when}, and then connected computers must sign in again. Wasn't you? Open your account and use "It wasn't me".`}
            actions={status.cloudUrl ? [{ label: pt ? 'Abrir minha conta' : 'Open my account', href: `${status.cloudUrl.replace(/\/+$/, '')}/conta`, primary: true }] : []} />
        }
        case 'words':
          return <Banner key={kind} kind={kind} tone="#f59e0b" icon={<KeyRound size={16} />}
            title={pt ? 'Seus backups já estão indo para a Cloud.' : 'Your backups are already going to Cloud.'}
            text={pt ? 'Falta uma coisa: anote suas 24 palavras de recuperação. Sem elas, se você perder este computador, ninguém abre esses backups — nem nós.' : 'One thing left: write down your 24 recovery words. Without them, if you lose this computer, nobody can open these backups — not even us.'}
            actions={[
              { label: pt ? 'Mostrar palavras' : 'Show words', onClick: () => openCloudDialog('words'), primary: true },
              { label: pt ? 'Lembrar depois' : 'Remind me later', write: true, onClick: () => cloudNoticesStore.set({ ...notices, wordsLater: { at: Date.now(), toastAt: status.key?.wordsToastAt ?? null } }) },
            ]} />
        case 'key':
          return <Banner key={kind} kind={kind} tone="#f59e0b" icon={<KeyRound size={16} />}
            title={pt ? 'Falta abrir sua chave de backup neste computador.' : 'Unlock your backup key on this computer.'}
            text={pt ? 'Seus backups ficam cifrados com uma chave que só você tem. Até abrir, os backups daqui ficam só no disco.' : 'Your backups are encrypted with a key only you have. Until you unlock it, backups from here stay on this disk only.'}
            actions={[{ label: pt ? 'Usar minhas 24 palavras' : 'Use my 24 words', write: true, onClick: () => openCloudDialog('recover'), primary: true }]} />
        case 'full':
          return <Banner key={kind} kind={kind} tone="#ef4444" icon={<AlertTriangle size={16} />}
            title={pt ? 'Sua Cloud está cheia' : 'Your Cloud is full'}
            text={plan ? (pt
              ? `(${bytesText(plan.usedBytes, lang)} de ${bytesText(plan.quotaBytes, lang)}, plano ${planName(plan.id)}). O backup mais antigo deste computador é apagado para caber o novo; o plano guarda ${retentionText(plan.id, lang)}.`
              : `(${bytesText(plan.usedBytes, lang)} of ${bytesText(plan.quotaBytes, lang)}, ${planName(plan.id)} plan). This computer's oldest backup is removed to fit the new one; your plan keeps ${retentionText(plan.id, lang)}.`) : ''}
            actions={status.cloudUrl ? [{ label: pt ? 'Ver planos' : 'See plans', href: status.cloudUrl }] : []} />
        case 'migration':
          return <Banner key={kind} kind={kind} tone="var(--anthropic-orange)" icon={<Cloud size={16} />}
            title={pt ? 'Seus backups agora vão para a Agentistics Cloud' : 'Your backups now go to Agentistics Cloud'}
            text={pt
              ? `${plan ? `(plano ${planName(plan.id)}: ${retentionText(plan.id, lang)}). ` : ''}O GitHub parou de receber backups novos; os que já estão em ${repo} continuam lá e você pode restaurá-los quando quiser. Se sair da Cloud, o GitHub volta a ser usado.`
              : `${plan ? `(${planName(plan.id)} plan: ${retentionText(plan.id, lang)}). ` : ''}GitHub no longer receives new backups; the ones already in ${repo} stay there and you can restore them anytime. If you sign out of Cloud, GitHub is used again.`}
            actions={[{ label: pt ? 'Entendi' : 'Got it', write: true, onClick: () => cloudNoticesStore.set({ ...notices, migrationClosed: true }) }]} />
        case 'left':
          return <Banner key={kind} kind={kind} tone="#f59e0b" icon={<AlertTriangle size={16} />}
            title={pt ? 'Este computador saiu da Cloud.' : 'This computer is no longer connected to Cloud.'}
            text={next}
            actions={[{ label: pt ? 'Entrar de novo' : 'Sign in again', write: true, onClick: () => void startSignIn(), primary: true }]} />
        case 'newpc': {
          const fresh = newComputers(status, notices)
          const c = fresh[0]!
          const os = c.os ? OS_LABEL[c.os] : ''
          return <Banner key={kind} kind={kind} tone="#f59e0b" icon={<Monitor size={16} />}
            title={pt ? `Novo computador conectado: ${c.name}${os ? ` (${os})` : ''}.` : `New computer connected: ${c.name}${os ? ` (${os})` : ''}.`}
            text={pt ? 'Não foi você? Remova em Configurações → Cloud → Computadores.' : "Wasn't you? Remove it in Settings → Cloud → Computers."}
            actions={[
              { label: pt ? 'Ver computadores' : 'See computers', onClick: () => navigate('/settings/cloud') },
              { label: pt ? 'Foi eu' : 'That was me', write: true, onClick: () => cloudNoticesStore.set({ ...notices, seenComputers: [...(notices.seenComputers ?? []), c.id] }) },
            ]} />
        }
      }
    })}
  </div>
}
