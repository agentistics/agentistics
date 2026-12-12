import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let ChipSelect: typeof import('./ChipSelect').ChipSelect
let PickerMenu: typeof import('./PickerMenu').PickerMenu
let MarkdownEditor: typeof import('./MarkdownEditor').MarkdownEditor
let DIALOG_Z: number
let root: Root | undefined
let host: HTMLDivElement
let oldAct: unknown
beforeAll(async () => {
  GlobalRegistrator.register({ width: 1440, height: 900 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT; (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  ChipSelect = (await import('./ChipSelect')).ChipSelect
  PickerMenu = (await import('./PickerMenu')).PickerMenu
  MarkdownEditor = (await import('./MarkdownEditor')).MarkdownEditor
  DIALOG_Z = 10000 // the highest dialog overlay in use (2000–10000)
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove() })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct; await GlobalRegistrator.unregister() })

test('a ChipSelect panel opened inside a dialog is stacked above every dialog overlay', async () => {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => {
    root = createRoot(host)
    root.render(
      <div style={{ position: 'fixed', inset: 0, zIndex: 2000 }}>
        <ChipSelect
          value="a" title="Type"
          options={[{ value: 'a', label: 'A', color: '#888', dim: 'transparent' }, { value: 'b', label: 'B', color: '#888', dim: 'transparent' }]}
          onPick={() => {}}
        />
      </div>,
    )
  })
  await act(async () => { (host.querySelector('button') as HTMLButtonElement).click() })
  const panel = document.querySelector('[data-chip-select-panel]') as HTMLElement
  expect(panel).not.toBeNull()
  expect(Number(panel.style.zIndex)).toBeGreaterThan(DIALOG_Z)
})

test('a PickerMenu panel AND its backdrop opened inside a dialog are stacked above every dialog overlay', async () => {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => {
    root = createRoot(host)
    root.render(
      <div style={{ position: 'fixed', inset: 0, zIndex: 2000 }}>
        <PickerMenu title="Columns" items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value={['a']} onChange={() => {}}>Columns</PickerMenu>
      </div>,
    )
  })
  await act(async () => { (host.querySelector('button') as HTMLButtonElement).click() })
  const panel = document.querySelector('[role="dialog"][aria-label="Columns"]') as HTMLElement
  expect(panel).not.toBeNull()
  const backdrop = panel.previousElementSibling as HTMLElement
  expect(backdrop).not.toBeNull()
  expect(Number(panel.style.zIndex)).toBeGreaterThan(DIALOG_Z)
  expect(Number(backdrop.style.zIndex)).toBeGreaterThan(DIALOG_Z)
  expect(Number(backdrop.style.zIndex)).toBeLessThan(Number(panel.style.zIndex))
})

test('the Markdown editor injects no <style> element (strict CSP)', async () => {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<MarkdownEditor value="# hi" onChange={() => {}} ariaLabel="Detail" />) })
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  expect(document.querySelector('.ProseMirror')).not.toBeNull()
  expect(document.querySelectorAll('style').length).toBe(0)
  expect(document.querySelector('style[data-tiptap-style]')).toBeNull()
})
