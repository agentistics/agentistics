/**
 * UpgradeOverlay.tsx — what the screen shows while the machine updates itself.
 *
 * Drawn from `useUpgradeFlow()` and nothing else, so the popup in the Nay window and the bell's
 * sheet start the same flow and see the same loader. Every step it narrates is a REAL stage
 * (`upgradeSteps.ts`): the bar under "Download" is bytes over content-length when GitHub sent one
 * and absent otherwise, never a timer dressed up as progress. The line above it rotates through
 * the step's phrase pool (`updateI18n.ts`).
 *
 * It owns the page while it runs (an upgrade restarts the process serving it, so nothing behind
 * it would work anyway) and gives it back on failure or timeout, with the reason in words.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { RotateCw, X } from 'lucide-react'
import type { Lang } from '@agentistics/core'
import { PHRASE_ROTATE_MS, pickPhrase, ut, versionSeed } from '../lib/updateI18n'
import { dismissFlow, restoreFailedUpgrade, startUpgrade, useUpgradeFlow } from '../lib/upgradeFlow'
import { prefersReducedMotion } from '../lib/nayNotifyAnim'
import { StageText, canvasStyle, titleText, useRunScene, useStageRefs } from './UpdateStage'
import { ModalPortal } from './ModalPortal'

const sentence = (text: string) => /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`

/** The updater's detailed diagnostics are in English; give the step in the selected language too.
 *  The page's OWN sentences (`local`) are complete and are never attributed to the updater. */
export function failureReason(lang: Lang, reason: string | null, source: 'updater' | 'local' = 'updater'): string {
  if (!reason) return ut(lang, 'loader.reason_unknown')
  if (source === 'local') return sentence(reason)
  // The downloaded file did not pass its check: say that in words; the codes stay in the update log.
  const check = checkKind(reason)
  if (check) return ut(lang, `loader.check_${check}`)
  if (lang !== 'pt') return sentence(`The updater reported an error: ${reason}`)
  const r = reason.toLowerCase()
  const label = /permission|eacces|eperm/.test(r) ? 'Permissão negada'
    : /another update/.test(r) ? 'Já existe outra atualização em andamento'
    : /download/.test(r) ? 'Falha no download'
    : /version check/.test(r) ? 'Falha ao consultar a versão'
    : /unsupported platform/.test(r) ? 'Plataforma não suportada'
    : /restart|server|launchctl/.test(r) ? 'Falha ao reiniciar ou confirmar o servidor'
    : /binary|install|write|back up/.test(r) ? 'Falha ao verificar ou trocar o aplicativo'
    : 'O atualizador informou um erro'
  return sentence(`${label}: ${reason}`)
}

/** Reason, then the next step, then what stays true meanwhile. */
function failureText(lang: Lang, flow: { phase: string; message: string | null; source?: 'updater' | 'local'; restartReady?: boolean }): string {
  const reason = failureReason(lang, flow.message, flow.source)
  if (flow.restartReady) return `${reason} ${ut(lang, 'loader.restart_body')}`
  if (flow.phase === 'timeout') return `${reason} ${ut(lang, 'loader.timeout_body')}`
  // The generic "try again" is already the body's last sentence; only a specific step is added.
  const action = failureAction(lang, flow.message)
  const step = action === ut(lang, 'loader.failure_action') ? '' : `${action} `
  return `${reason} ${step}${ut(lang, 'loader.failed_body')}`
}

export function failureAction(lang: Lang, reason: string | null): string {
  const r = reason?.toLowerCase() ?? ''
  // The internet is blamed only when fetching itself failed — never for a file that already arrived.
  return ut(lang, checkKind(r) ? 'loader.failure_action'
    : /permission|eacces|eperm/.test(r) ? 'loader.action_permission'
    : /download (failed|interrupted)|downloaded file|version check failed/.test(r) ? 'loader.action_network'
    : /unsupported platform/.test(r) ? 'loader.action_platform' : 'loader.failure_action')
}

/** `new version check failed [kind]: …`, written by `upgrade-progress.ts`. */
function checkKind(reason: string) {
  const m = /new version check failed \[(timeout|spawn|signal|exit|silent|version)\]/i.exec(reason)
  return (m?.[1]?.toLowerCase() ?? null) as 'timeout' | 'spawn' | 'signal' | 'exit' | 'silent' | 'version' | null
}

export function UpgradeOverlay({ lang, isMobile }: { lang: Lang; isMobile: boolean }) {
  const flow = useUpgradeFlow()
  const [reduced] = useState(prefersReducedMotion)
  const [tick, setTick] = useState(0)
  const step = flow.view?.step ?? 'data'
  const active = flow.phase !== 'idle'
  const stopped = flow.phase === 'failed' || flow.phase === 'timeout'
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const flowRef = useRef(flow)
  flowRef.current = flow
  const refs = useStageRefs()
  // "Restart now" asks first: it takes the app offline for a few seconds (owner rule — a notice
  // offers the action itself, behind a confirmation).
  const [confirming, setConfirming] = useState(false)
  useEffect(() => { void restoreFailedUpgrade(lang === 'pt' ? 'pt' : 'en') }, [])
  useEffect(() => { if (!stopped) setConfirming(false) }, [stopped])

  // A new line every few seconds while a step lasts; a new step starts its own pool from the top.
  useEffect(() => { setTick(0) }, [step])
  useEffect(() => {
    if (!active || reduced || stopped) return
    const t = window.setInterval(() => setTick(n => n + 1), PHRASE_ROTATE_MS)
    return () => window.clearInterval(t)
  }, [active, reduced, stopped])

  useRunScene({ canvas, refs, flowRef, lang, reduced, isMobile, enabled: active })

  if (!active) return null
  const phraseKey = pickPhrase(step, versionSeed(flow.target), tick)

  return (
    <ModalPortal z={10050}><div
      role="dialog"
      aria-modal="true"
      aria-label={titleText(lang, 'loader.title', flow.from, flow.target)}
      data-testid="upgrade-overlay"
      data-step={step}
      data-phase={flow.phase}
      style={{ position: 'fixed', inset: 0, zIndex: 10050, background: '#0a0a0f', color: 'rgba(255,255,255,.95)', fontFamily: 'inherit' }}
    >
      <canvas ref={canvas} aria-hidden style={canvasStyle} />
      {!stopped ? (
        <StageText
          lang={lang} isMobile={isMobile} refs={refs} from={flow.from} to={flow.target} title="loader.title" note
          phrase={<span key={phraseKey} className="ag-upd-phrase">{ut(lang, phraseKey)}…</span>}
        />
      ) : (
        <div role="alert" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16, textAlign: 'center', background: 'rgba(10,10,15,.72)' }}>
          <div style={{ maxWidth: 400 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: flow.restartReady ? '#fdba74' : '#fca5a5', marginBottom: 6 }}>
              {ut(lang, flow.restartReady ? 'loader.restart_title' : flow.phase === 'failed' ? 'loader.failed_title' : 'loader.timeout_title')}
            </div>
            <p style={{ fontSize: 13, color: '#cbd5e1', margin: '0 0 16px', lineHeight: 1.6 }}>
              {confirming
                ? ut(lang, 'loader.restart_confirm')
                : failureText(lang, flow)}
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              {confirming ? (
                <>
                  {/* The new binary is already on disk, so the server answers this press with a
                      restart only (`upgrade-web.ts`'s `restartOnly`) — nothing is downloaded again. */}
                  <button data-agx-write type="button" data-testid="upgrade-restart-confirm" onClick={() => { const v = flow.target; setConfirming(false); dismissFlow(); void startUpgrade(v, lang === 'pt' ? 'pt' : 'en') }} style={primaryBtn}>
                    <RotateCw size={14} /> {ut(lang, 'loader.restart_confirm_yes')}
                  </button>
                  <button type="button" onClick={() => setConfirming(false)} style={ghostBtn}>
                    <X size={14} /> {ut(lang, 'loader.cancel')}
                  </button>
                </>
              ) : (
                <>
                  {flow.restartReady ? (
                    <button data-agx-write type="button" data-testid="upgrade-restart-now" onClick={() => setConfirming(true)} style={primaryBtn}>
                      <RotateCw size={14} /> {ut(lang, 'loader.restart_now')}
                    </button>
                  ) : (
                    <button data-agx-write type="button" onClick={() => { const v = flow.target; dismissFlow(); void startUpgrade(v, lang === 'pt' ? 'pt' : 'en') }} style={primaryBtn}>
                      <RotateCw size={14} /> {ut(lang, flow.phase === 'timeout' ? 'loader.restart_now' : 'loader.retry')}
                    </button>
                  )}
                  <button type="button" onClick={dismissFlow} style={ghostBtn}>
                    <X size={14} /> {ut(lang, 'loader.dismiss')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div></ModalPortal>
  )
}

// @touch-intentional — the loader's recovery actions are full dialog buttons, 44px on every screen.
const primaryBtn: CSSProperties = {
  // @touch-intentional — a full dialog button; 44px of paint on every screen.
  display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 18px', borderRadius: 10,
  border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 700, background: '#f97316', color: '#fff',
}
// @touch-intentional — see primaryBtn.
const ghostBtn: CSSProperties = {
  // @touch-intentional — a full dialog button; 44px of paint on every screen.
  display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 18px', borderRadius: 10,
  border: '1px solid rgba(148,163,184,0.35)', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
  fontSize: 13.5, fontWeight: 600, color: '#cbd5e1',
}
