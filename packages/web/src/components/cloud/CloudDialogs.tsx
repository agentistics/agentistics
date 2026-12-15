/**
 * The Cloud's dialogs (PV.9d): sign-in (opening → "use a code" → device code → connected / denied /
 * expired), sign out, the 24 words (shown once, three typed back) and opening the key with the words.
 * All are `ConfirmModal` (a bottom sheet on a phone), so the app stays usable behind them.
 * Mounted once, by `CloudHost`.
 */
import { useEffect, useRef, useState } from 'react'
import { Cloud, KeyRound } from 'lucide-react'
import { ConfirmModal, dialogButtonStyle, DialogActions } from '../../pages/settings/primitives'
import { useIsMobile } from '../../hooks/useIsMobile'
import {
  closeSignIn, confirmCloudWords, openCloudDialog, openSignInPage, recoverWithWords, refreshCloud, showWords, signOut, startSignIn,
  useCloud, useDeviceCode, useNow, type WordsHandout,
} from '../../lib/cloudStore'
import { countdown, planName, prettyCode, signInStep, type CloudStatus } from '../../lib/cloudView'

const note = { fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, margin: 0 } as const
const errorStyle = { fontSize: 12.5, color: '#ef4444', margin: 0, lineHeight: 1.5 } as const

function Spinner() {
  return (
    <span aria-hidden style={{
      width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--border)', borderTopColor: 'var(--anthropic-orange)',
      display: 'inline-block', flexShrink: 0, animation: 'ag-cloud-spin 0.9s linear infinite',
    }}><style>{'@keyframes ag-cloud-spin{to{transform:rotate(360deg)}}'}</style></span>
  )
}

function SignInDialog({ lang }: { lang: 'pt' | 'en' }) {
  const { status, dialog, starting, error } = useCloud()
  const isMobile = useIsMobile()
  const pt = lang === 'pt'
  const login = status?.login ?? null
  const open = dialog === 'signin'
  const now = useNow(open && (login?.phase === 'browser' || login?.phase === 'code'))
  const [copied, setCopied] = useState(false)
  const step = login ? signInStep(login, now) : error ? 'failed' : 'opening'
  const btn = (kind: 'secondary' | 'primary') => dialogButtonStyle(kind, isMobile)
  const close = () => void closeSignIn()

  const title = step === 'code' ? (pt ? 'Entrar com um código' : 'Sign in with a code')
    : step === 'connected' ? (pt ? 'Conectado à Cloud' : 'Signed in to Cloud')
      : step === 'denied' || step === 'expired' || step === 'failed' ? (pt ? 'Não foi possível entrar' : 'Sign-in did not finish')
        : pt ? 'Entrar na Cloud' : 'Sign in to Cloud'

  const footer = (() => {
    if (step === 'code') {
      return <DialogActions>
        <button type="button" style={btn('secondary')} onClick={close}>{pt ? 'Cancelar' : 'Cancel'}</button>
        <button type="button" style={btn('primary')} onClick={() => {
          void navigator.clipboard?.writeText(login?.userCode ?? '').then(() => setCopied(true)).catch(() => {})
        }}>{copied ? (pt ? 'Copiado' : 'Copied') : pt ? 'Copiar código' : 'Copy code'}</button>
      </DialogActions>
    }
    if (step === 'waiting') {
      return <DialogActions>
        <button type="button" style={btn('secondary')} onClick={() => { if (login) void openSignInPage(login) }}>{pt ? 'Abrir de novo' : 'Open again'}</button>
        <button data-agx-write type="button" style={btn('primary')} disabled={starting} onClick={() => void useDeviceCode()}>{pt ? 'Usar código' : 'Use a code'}</button>
      </DialogActions>
    }
    if (step === 'denied' || step === 'expired' || step === 'failed') {
      return <DialogActions>
        <button type="button" style={btn('secondary')} onClick={close}>{pt ? 'Fechar' : 'Close'}</button>
        <button data-agx-write type="button" style={btn('primary')} onClick={() => void startSignIn()}>{pt ? 'Tentar de novo' : 'Try again'}</button>
      </DialogActions>
    }
    return <DialogActions>
      <button type="button" style={btn(step === 'connected' ? 'primary' : 'secondary')} onClick={close}>
        {step === 'connected' ? (pt ? 'Fechar' : 'Close') : pt ? 'Cancelar' : 'Cancel'}
      </button>
    </DialogActions>
  })()

  return (
    <ConfirmModal open={open} title={title} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={close}
      tone="default" icon={step === 'code' ? <KeyRound size={17} /> : <Cloud size={17} />} footer={footer} mobileSheet
      closeLabel={pt ? 'Fechar' : 'Close'}>
      <div data-signin-step={step} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(step === 'opening' || step === 'waiting') && <>
          <p style={note}>{pt ? 'Continue no navegador… entre por lá e volte para cá.' : 'Continue in your browser… sign in there and come back.'}</p>
          <p style={{ ...note, display: 'flex', alignItems: 'center', gap: 9, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            <Spinner />{step === 'waiting'
              ? (pt ? 'Ainda esperando. A volta não chegou: abra de novo ou use um código.' : 'Still waiting. Nothing came back: open it again or use a code.')
              : (pt ? 'Abrindo o navegador…' : 'Opening your browser…')}
          </p>
          {login?.authorizationUrl && (
            <a href={login.authorizationUrl} target="_blank" rel="noreferrer noopener" style={{ fontSize: 12.5, color: 'var(--anthropic-orange)', minHeight: isMobile ? 44 : undefined, display: 'inline-flex', alignItems: 'center' }}>
              {pt ? 'Não abriu? Abra por este link.' : "Didn't open? Use this link."}
            </a>
          )}
        </>}
        {step === 'code' && login && <>
          <p style={note}>
            {login.reason === 'remote'
              ? (pt ? 'Este painel está aberto em outro aparelho. ' : 'This dashboard is open on another device. ')
              : login.reason === 'ssh' || login.reason === 'headless'
                ? (pt ? 'Este computador não tem navegador por aqui. ' : "There's no browser on this computer. ") : ''}
            {pt ? 'Abra ' : 'Open '}
            <a href={login.verificationUriComplete || login.verificationUri} target="_blank" rel="noreferrer noopener" style={{ color: 'var(--text-primary)', fontWeight: 700, overflowWrap: 'anywhere' }}>{login.verificationUri}</a>
            {pt ? ' em qualquer navegador — pode ser no celular — e digite o código.' : ' in any browser — your phone is fine — and enter the code.'}
          </p>
          <div style={{
            border: '1px dashed color-mix(in srgb, var(--anthropic-orange) 55%, transparent)', borderRadius: 10, background: 'var(--bg-elevated)',
            padding: '18px 8px', textAlign: 'center', fontFamily: 'ui-monospace, monospace', fontSize: 26, fontWeight: 700, letterSpacing: '0.12em',
            color: 'var(--text-primary)', userSelect: 'all',
          }}>{prettyCode(login.userCode ?? '')}</div>
          <p style={{ ...note, display: 'flex', alignItems: 'center', gap: 9, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            <Spinner />{pt ? 'Esperando a aprovação · expira em ' : 'Waiting for approval · expires in '}{countdown(login.expiresAt, now)}
          </p>
        </>}
        {step === 'connected' && <p style={note}>{connectedLine(status, lang)}</p>}
        {step === 'denied' && <p style={note}>{pt ? 'Nada foi conectado: o pedido foi recusado no navegador.' : 'Nothing was connected: the request was declined in the browser.'}</p>}
        {step === 'expired' && <p style={note}>{pt ? 'O pedido expirou. Tente de novo.' : 'The request expired. Try again.'}</p>}
        {step === 'failed' && <p style={note}>{login?.sentence || error || (pt ? 'Algo deu errado. Nada foi conectado.' : 'Something went wrong. Nothing was connected.')}</p>}
      </div>
    </ConfirmModal>
  )
}

export function connectedLine(s: CloudStatus | null, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  const plan = s?.plan ? (pt ? ` · plano ${planName(s.plan.id)}` : ` · ${planName(s.plan.id)} plan`) : ''
  const backup = s && s.backup.schedule === 'daily' && s.backup.atHour !== null
    ? (pt ? ` · backup diário às ${s.backup.atHour}h` : ` · daily backup at ${s.backup.atHour}:00`) : ''
  const who = s?.account?.email
  const head = who ? (pt ? `Conectado como ${who}` : `Signed in as ${who}`) : pt ? 'Este computador está conectado' : 'This computer is signed in'
  return `${head}${plan}${backup}.`
}

function SignOutDialog({ lang }: { lang: 'pt' | 'en' }) {
  const { status, dialog } = useCloud()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pt = lang === 'pt'
  const repo = status?.backup.githubRepo
  const next = repo
    ? (pt ? `Os próximos voltam para o GitHub (${repo}).` : `Next ones go to GitHub (${repo}) again.`)
    : pt ? 'Os próximos ficam só no disco.' : 'Next ones stay on this disk only.'
  return (
    <ConfirmModal open={dialog === 'signout'} title={pt ? 'Sair da Cloud?' : 'Sign out of Cloud?'} busy={busy} mobileSheet
      message={pt
        ? `Os backups deste computador param de ir para a Cloud. Os que já estão lá ficam até o fim do prazo do plano. ${next}`
        : `Backups from this computer stop going to Cloud. The ones already there stay until your plan's retention ends. ${next}`}
      confirmLabel={pt ? 'Sair' : 'Sign out'} cancelLabel={pt ? 'Cancelar' : 'Cancel'}
      onCancel={() => openCloudDialog(null)}
      onConfirm={() => {
        setBusy(true); setError(null)
        void signOut().then((e) => { setBusy(false); if (e) setError(e); else openCloudDialog(null) })
      }}>
      {error && <p style={errorStyle}>{error}</p>}
    </ConfirmModal>
  )
}

const inputStyle = (isMobile: boolean) => ({
  width: '100%', boxSizing: 'border-box' as const, padding: isMobile ? '10px 11px' : '8px 11px', background: 'var(--bg-elevated)',
  border: '1px solid var(--border)', borderRadius: 7, fontSize: isMobile ? 16 : 13, color: 'var(--text-primary)', fontFamily: 'inherit',
  minHeight: isMobile ? 44 : undefined,
})

/** Step 1 shows the 24 words (behind the vault's gesture), step 2 asks three of them back. */
function WordsDialog({ lang }: { lang: 'pt' | 'en' }) {
  const { dialog } = useCloud()
  const isMobile = useIsMobile()
  const pt = lang === 'pt'
  const [handout, setHandout] = useState<WordsHandout | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState(['', '', ''])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const asked = useRef(false)
  const open = dialog === 'words'

  useEffect(() => {
    if (!open) { asked.current = false; setHandout(null); setConfirming(false); setTyped(['', '', '']); setError(null); setBusy(false); return }
    if (asked.current) return
    asked.current = true
    setBusy(true)
    void showWords().then((r) => { setBusy(false); if (r.ok) setHandout(r.handout); else setError(r.sentence) })
  }, [open])

  const close = () => openCloudDialog(null)
  const submit = () => {
    if (!handout) return
    setBusy(true); setError(null)
    void confirmCloudWords(handout.handle, typed.map((w) => w.trim())).then((r) => {
      setBusy(false)
      if (r.ok) close()
      else setError(r.sentence)
    })
  }

  return (
    <ConfirmModal open={open} tone="default" icon={<KeyRound size={17} />} mobileSheet maxWidth={520} lockCancel={false}
      title={confirming ? (pt ? 'Confirme 3 palavras' : 'Confirm 3 words') : pt ? 'Suas 24 palavras' : 'Your 24 words'}
      message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={close}
      footer={<DialogActions>
        <button type="button" style={dialogButtonStyle('secondary', isMobile)} onClick={confirming ? () => setConfirming(false) : close}>
          {confirming ? (pt ? 'Voltar às palavras' : 'Back to the words') : pt ? 'Fechar' : 'Close'}
        </button>
        {handout && <button data-agx-write type="button" disabled={busy || (confirming && typed.some((w) => !w.trim()))} style={dialogButtonStyle('primary', isMobile)}
          onClick={confirming ? submit : () => setConfirming(true)}>
          {confirming ? (pt ? 'Confirmar' : 'Confirm') : pt ? 'Anotei' : "I wrote them down"}
        </button>}
      </DialogActions>}>
      {!handout && !error && <p style={note}>{pt ? 'Pedindo a confirmação do cofre…' : 'Asking the vault to confirm it is you…'}</p>}
      {handout && !confirming && <>
        <p style={note}>{pt ? 'Anote no papel, na ordem. Sem elas, se você perder este computador, ninguém abre os backups — nem nós.' : 'Write them on paper, in order. Without them, if you lose this computer, nobody can open your backups — not even us.'}</p>
        <ol data-cloud-words style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 6 }}>
          {handout.words.map((w, i) => (
            <li key={i} style={{ display: 'flex', gap: 6, padding: '6px 8px', borderRadius: 6, background: 'var(--bg-elevated)', fontSize: 12.5, fontFamily: 'ui-monospace, monospace', color: 'var(--text-primary)' }}>
              <span style={{ color: 'var(--text-tertiary)', width: 20, flexShrink: 0 }}>{i + 1}</span>{w}
            </li>
          ))}
        </ol>
      </>}
      {handout && confirming && handout.positions.map((p, i) => (
        <label key={p} style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-tertiary)' }}>
          {pt ? `Palavra nº ${p}` : `Word #${p}`}
          <input value={typed[i]} autoFocus={i === 0} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off"
            onChange={(e) => setTyped((t) => t.map((v, k) => (k === i ? e.target.value : v)))}
            onKeyDown={(e) => { if (e.key === 'Enter' && typed.every((w) => w.trim())) submit() }}
            style={inputStyle(isMobile)} />
        </label>
      ))}
      {error && <p style={errorStyle}>{error}</p>}
    </ConfirmModal>
  )
}

/** The second computer: the person types the 24 words; the vault's gesture is asked in the same step. */
function RecoverDialog({ lang }: { lang: 'pt' | 'en' }) {
  const { dialog } = useCloud()
  const isMobile = useIsMobile()
  const pt = lang === 'pt'
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = dialog === 'recover'
  useEffect(() => { if (!open) { setWords(''); setError(null); setBusy(false) } }, [open])
  const count = words.trim() ? words.trim().split(/\s+/).length : 0
  return (
    <ConfirmModal open={open} tone="default" icon={<KeyRound size={17} />} mobileSheet maxWidth={520} busy={busy}
      title={pt ? 'Usar minhas 24 palavras' : 'Use my 24 words'}
      message={pt ? 'Elas abrem sua chave de backup neste computador e não ficam guardadas.' : 'They open your backup key on this computer and are not stored.'}
      confirmLabel={busy ? (pt ? 'Abrindo…' : 'Opening…') : pt ? 'Abrir a chave' : 'Unlock the key'} cancelLabel={pt ? 'Cancelar' : 'Cancel'}
      onCancel={() => openCloudDialog(null)}
      onConfirm={() => {
        if (count !== 24) { setError(pt ? `São 24 palavras (você digitou ${count}).` : `It takes 24 words (you typed ${count}).`); return }
        setBusy(true); setError(null)
        void recoverWithWords(words).then((r) => { setBusy(false); if (r.ok) openCloudDialog(null); else setError(r.sentence) })
      }}>
      <textarea value={words} onChange={(e) => setWords(e.target.value)} rows={4} autoCapitalize="none" autoCorrect="off" spellCheck={false}
        autoComplete="off" aria-label={pt ? '24 palavras' : '24 words'} style={{ ...inputStyle(isMobile), resize: 'vertical' }} />
      {error && <p style={errorStyle}>{error}</p>}
    </ConfirmModal>
  )
}

/** The key set-up and the first backup run on the server right after a sign-in: read the status again shortly. */
function useRefreshAfterSignIn() {
  const { status } = useCloud()
  const login = status?.login
  const done = login?.phase === 'connected' ? login.id : null
  useEffect(() => {
    if (!done) return
    const id = setTimeout(() => void refreshCloud(), 4000)
    return () => clearTimeout(id)
  }, [done])
}

export function CloudHost({ lang }: { lang: 'pt' | 'en' }) {
  useRefreshAfterSignIn()
  return <>
    <SignInDialog lang={lang} />
    <SignOutDialog lang={lang} />
    <WordsDialog lang={lang} />
    <RecoverDialog lang={lang} />
  </>
}
