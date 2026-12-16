/**
 * hpParts.tsx — the small pieces the provider screens share: the HTTP door, the provider logo (served same-origin by
 * the host's cache, monogram when there is none), the step pills of the connect window, the harness chip (glass +
 * gradient edge — never an underline), the list box and its rows, and the connection-test result block.
 */
import React, { useState } from 'react'
import { Check, ChevronRight, Lock, Plus } from 'lucide-react'
import { HarnessMark } from '../../../components/sessions/HarnessMark'
import { Pill } from '../../../components/Pill'
import { hueOf, monogramOf, harnessName, type HpAnswer, type HpCopy, type HpHarness, type HpTestResult, type Lang } from './hpModel'

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────────

async function read<T>(res: Response): Promise<HpAnswer<T>> {
  const body = await res.json().catch(() => null) as { ok?: boolean; value?: T; code?: string; sentence?: { en: string; pt: string } } | null
  if (res.status === 429) return { ok: false, code: 'http-429', sentence: { pt: 'Muitas tentativas. Aguarde e tente novamente mais tarde.', en: 'Too many attempts. Please wait and try again later.' } }
  if (body && body.ok === true) return { ok: true, value: body.value as T }
  return { ok: false, code: body?.code ?? `http-${res.status}`, ...(body?.sentence ? { sentence: body.sentence } : {}) }
}

export async function hpGet<T>(path: string): Promise<HpAnswer<T>> {
  try { return await read<T>(await fetch(`/api/harness-providers${path}`)) } catch { return { ok: false, code: 'offline' } }
}

export async function hpPost<T>(path: string, body: unknown): Promise<HpAnswer<T>> {
  try {
    return await read<T>(await fetch(`/api/harness-providers${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
  } catch { return { ok: false, code: 'offline' } }
}

// ── visuals ──────────────────────────────────────────────────────────────────────────────────────

// Image errors (including 404/429) are terminal for this page. Shared by every provider screen and remount.
const failedLogoUrls = new Set<string>()

/** The provider's logo from the host's cache; a monogram on a tinted plate when it has none. */
export function ProviderLogo({ id, name, logo, size = 28 }: { id: string; name: string; logo?: string; size?: number }) {
  const [failed, setFailed] = useState<string | null>(null)
  const box: React.CSSProperties = { width: size, height: size, borderRadius: size >= 26 ? 7 : 6, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }
  if (id.startsWith('custom:') || !logo || failed === logo || failedLogoUrls.has(logo)) {
    const custom = id.startsWith('custom:')
    return <span aria-hidden data-hp-logo="mono" style={{ ...box, background: custom ? 'var(--bg-elevated)' : `hsl(${hueOf(id)} 45% 42%)`, color: custom ? 'var(--text-secondary)' : '#fff', fontWeight: 800, fontSize: size >= 26 ? 12 : 10 }}>{custom ? '＋' : monogramOf(name)}</span>
  }
  return <span aria-hidden data-hp-logo="img" style={{ ...box, background: '#fff', border: '1px solid var(--border)' }}>
    <img alt="" src={logo} onError={() => { failedLogoUrls.add(logo); setFailed(logo) }} style={{ width: Math.round(size * 0.64), height: Math.round(size * 0.64) }} />
  </span>
}

/** The connect window's step pills: done ✓, current (accent), next (quiet). */
export function ProviderSteps({ labels, current }: { labels: readonly string[]; current: number }) {
  return <ol data-hp-steps aria-label="steps" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
    {labels.map((l, i) => {
      const n = i + 1, on = n === current, done = n < current
      return <li key={l} aria-current={on ? 'step' : undefined} data-hp-step={on ? 'current' : done ? 'done' : 'next'} style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, padding: '3px 8px 3px 3px', borderRadius: 999,
        color: on ? 'var(--text-primary)' : 'var(--text-tertiary)', border: `1px solid ${on ? 'var(--border)' : 'var(--border-subtle)'}`, background: on ? 'var(--bg-card)' : 'transparent',
      }}>
        <span aria-hidden style={{ width: 17, height: 17, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700,
          background: on ? 'var(--anthropic-orange-dim)' : done ? 'var(--accent-green-dim)' : 'var(--bg-elevated)', color: on ? 'var(--anthropic-orange)' : done ? 'var(--accent-green)' : 'inherit' }}>{done ? <Check size={10} /> : n}</span>
        {l}
      </li>
    })}
  </ol>
}

/** The glass chip with a gradient edge (selected) — the house's selected state, never an underline. */
export const glassOn: React.CSSProperties = {
  color: 'var(--text-primary)', border: '1px solid transparent',
  background: 'linear-gradient(var(--bg-elevated), var(--bg-elevated)) padding-box, linear-gradient(135deg, rgba(217,119,6,.5), rgba(99,102,241,.3)) border-box',
}
export const chipBase: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 10px', borderRadius: 999,
  border: '1px solid var(--border)', color: 'var(--text-secondary)', whiteSpace: 'nowrap', background: 'transparent', fontFamily: 'inherit',
}

/**
 * "OpenCode · Hermes" on a connection: which harnesses use it. With `onAdd` the same chip is a button that gives the
 * harness this connection's key (D10); without it, it only says (`title` explains a harness that cannot be added).
 */
export function HarnessChip({ harness, on, onAdd, title, mobile, busy }: { harness: HpHarness; on: boolean; onAdd?: () => void; title?: string; mobile?: boolean; busy?: boolean }) {
  const style: React.CSSProperties = { ...chipBase, ...(on ? glassOn : { opacity: 0.75 }) }
  const body = <><HarnessMark harness={harness} size={14} />{harnessName(harness)}</>
  if (!on && onAdd) {
    return <button data-agx-write type="button" data-hp-chip={harness} data-on="false" data-hp-add={harness} title={title} aria-label={title} disabled={busy} onClick={onAdd}
      style={{ ...style, opacity: busy ? 0.5 : 1, cursor: busy ? 'default' : 'pointer', borderStyle: 'dashed', ...(mobile ? { minHeight: 44 } : {}) }}>{body}<Plus size={12} aria-hidden /></button>
  }
  return <span data-hp-chip={harness} data-on={on ? 'true' : 'false'} title={title} style={style}>{body}</span>
}

/** A filter chip (the picker's "Todos / Login com conta / Personalizado"). */
export function FilterChip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return <button type="button" aria-pressed={on} data-hp-filter={testId} onClick={onClick} style={{ ...chipBase, cursor: 'pointer', ...(on ? glassOn : {}) }}>{children}</button>
}

export function ListBox({ children, label, maxHeight }: { children: React.ReactNode; label?: string; maxHeight?: number }) {
  return <div role="list" aria-label={label} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', overflow: 'auto', background: 'var(--bg-card)', ...(maxHeight ? { maxHeight } : {}) }}>{children}</div>
}

export function ListGroup({ children }: { children: React.ReactNode }) {
  return <div role="presentation" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.07em', textTransform: 'uppercase', color: 'var(--text-tertiary)', padding: '8px 12px 4px', background: 'var(--bg-surface)', position: 'sticky', top: 0, zIndex: 1 }}>{children}</div>
}

/** One row of a list box. With `onClick` it is a button (the whole row); otherwise a plain row. */
export function ListRow({ lead, title, sub, trail, selected, onClick, mobile, testId, mono }: {
  lead?: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; trail?: React.ReactNode; selected?: boolean
  onClick?: () => void; mobile?: boolean; testId?: string; mono?: boolean
}) {
  const style: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', minWidth: 0, width: '100%',
    background: selected ? 'var(--bg-card-hover)' : 'transparent', textAlign: 'left', fontFamily: 'inherit', color: 'inherit',
    minHeight: mobile ? 52 : undefined, borderWidth: '1px 0 0', borderStyle: 'solid', borderColor: 'var(--border-subtle)', cursor: onClick ? 'pointer' : 'default',
  }
  const body = <>
    {lead}
    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <span style={{ fontSize: 13.5, fontWeight: mono ? 500 : 600, fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>{title}</span>
      {sub && <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</span>}
    </span>
    {trail ?? (onClick ? <ChevronRight size={15} aria-hidden style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} /> : null)}
  </>
  return onClick
    ? <button type="button" role="listitem" aria-current={selected ? 'true' : undefined} data-hp-row={testId} onClick={onClick} style={style}>{body}</button>
    : <div role="listitem" data-hp-row={testId} style={style}>{body}</div>
}

/** "🔒 The key is encrypted in the vault…" */
export function SecureNote({ children }: { children: React.ReactNode }) {
  return <div data-hp-secure style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'var(--text-secondary)', padding: '9px 11px', borderRadius: 'var(--radius-md)', background: 'var(--bg-card)', border: '1px solid var(--border)', margin: '2px 0 12px' }}>
    <Lock size={14} aria-hidden style={{ flexShrink: 0, marginTop: 1 }} /><span>{children}</span>
  </div>
}

/** The connection-test result block: what happened, and what to do. Network trouble is never "wrong key". */
export function TestResultBlock({ result, testing, providerName, t, lang }: { result: HpTestResult | null; testing?: boolean; providerName: string; t: HpCopy; lang: Lang }) {
  const tone = testing ? 'warn' : !result ? 'muted' : result.state === 'ok' ? 'ok' : result.state === 'refused' ? 'error' : result.state === 'untested' ? 'muted' : 'warn'
  const color = { ok: 'rgba(16,185,129,.3)', error: 'rgba(239,68,68,.3)', warn: 'rgba(245,158,11,.3)', muted: 'var(--border)' }[tone]
  const [title, note, glyph] = testing ? [t.testingTitle, t.testingNote, '…']
    : !result || result.state === 'untested' ? [t.untestedTitle, result?.sentence?.[lang] || t.untestedNote, '?']
    : result.state === 'ok' ? [t.okTitle, t.okNote(providerName, result.latencyMs, result.models), '✓']
    : result.state === 'refused' ? [t.badTitle, t.badNote, '!']
    : result.state === 'no-model-access' ? [t.noAccessTitle, result.sentence?.[lang] || t.badNote, '!']
    : [t.netTitle, result.sentence?.[lang] || t.netNote, '?']
  return <div role={tone === 'error' ? 'alert' : 'status'} data-hp-test={testing ? 'testing' : result?.state ?? 'none'} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, borderRadius: 'var(--radius-lg)', margin: '4px 0 12px', fontSize: 13, border: `1px solid ${color}` }}>
    <Pill tone={tone}>{glyph}</Pill>
    <div style={{ minWidth: 0 }}><b style={{ display: 'block', fontSize: 13.5 }}>{title}</b><span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{note}</span></div>
  </div>
}

export const label12: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }
export const hint12: React.CSSProperties = { fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.45 }
export const stepTitle: React.CSSProperties = { fontSize: 14, fontWeight: 600 }
