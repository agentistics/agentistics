/**
 * HARNESS.PICKER-VOLTA in a real DOM (happy-dom): the new-session picker is the card grid again
 * (no table); installed harnesses are selectable cards, every OTHER compatible harness is a dimmed
 * card with an Install affordance (or "How to install" when there is no integrated installer).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let mod: typeof import('./HarnessPicker')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  mod = await import('./HarnessPicker')
})
afterAll(async () => { await GlobalRegistrator.unregister() })

describe('HarnessPicker + withMissingHarnesses', () => {
  for (const lang of ['pt', 'en'] as const) test(`unknown catalog keeps its third state in Accounts and Settings (${lang})`, async () => {
    const { AccountsHarnesses } = await import('../../pages/settings/AccountsHarnesses')
    const { HarnessStatusBadge } = await import('../../pages/settings/HarnessesSettings')
    const unknown = { id: 'kimi', label: 'Kimi', installed: false, installUnverified: true as const, canInstall: true, authReady: false, ready: false, models: [], defaultModel: '', setup: {}, chat: false }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const note = lang === 'pt' ? 'instalação não verificada' : 'install not verified'
    await act(async () => root.render(createElement(AccountsHarnesses, { lang, catalog: [unknown], onChanged() {} })))
    const chip = host.querySelector('[data-harness-card="kimi"]') as HTMLButtonElement
    expect(chip.textContent).toContain(note)
    expect(chip.title).toContain(note)
    expect(chip.disabled).toBe(true)
    expect(chip.textContent).not.toContain(lang === 'pt' ? 'Instalar' : 'Install')
    expect(chip.title).not.toContain(lang === 'pt' ? 'não está instalado' : 'is not installed')
    expect(mod.withMissingHarnesses([], [unknown])?.[0]?.installUnverified).toBe(true)
    await act(async () => root.render(createElement(HarnessStatusBadge, { h: unknown, pt: lang === 'pt' })))
    expect(host.textContent).toContain(note)
    expect(host.textContent).not.toContain(lang === 'pt' ? 'Não instalado' : 'Not installed')
    await act(async () => root.unmount())
    host.remove()
  })
  test('installed cards select, missing ones are dimmed with Install, no table', async () => {
    const list = mod.withMissingHarnesses(
      [{ id: 'claude', label: 'Claude Code', installed: true }],
      [
        { id: 'claude', label: 'Claude Code', installed: true },
        { id: 'codex', label: 'Codex', installed: false, canInstall: true },
        { id: 'gemini', label: 'Gemini', installed: false, canInstall: false, setup: { docUrl: 'https://example.com/gemini' } },
      ],
    )
    expect(list?.map(h => h.id)).toEqual(['claude', 'codex', 'gemini'])
    const picked: string[] = []
    const installs: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(mod.HarnessPicker, { lang: 'en', harnesses: list, value: '', onChange: id => picked.push(id), onInstall: id => installs.push(id) }))
    })
    expect(host.querySelector('table, [data-harness-catalog]')).toBeNull()
    const claude = host.querySelector('[data-harness-card="claude"]') as HTMLElement
    const codex = host.querySelector('[data-harness-card="codex"]') as HTMLElement
    const gemini = host.querySelector('[data-harness-card="gemini"]') as HTMLAnchorElement
    expect(claude.style.opacity).toBe('1')
    expect(codex.style.opacity).not.toBe('1')
    expect(codex.textContent).toContain('Install')
    expect(gemini.tagName).toBe('A')
    expect(gemini.textContent).toContain('How to install')
    await act(async () => { claude.click(); codex.click() })
    expect(picked).toEqual(['claude'])
    expect(installs).toEqual(['codex'])
    await act(async () => { root.unmount() })
  })
})
