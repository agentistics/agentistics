import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, useState } from 'react'
import type { Root } from 'react-dom/client'
import { StatsPopover } from './StatsPopover'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
beforeAll(async () => {
  GlobalRegistrator.register()
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove() })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

function Page({ block }: { block?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <header>
        <StatsPopover block={block} open={open} onOpenChange={setOpen}
          trigger={<button onClick={() => setOpen(o => !o)}>Stats</button>}>
          <span>figures</span>
        </StatsPopover>
      </header>
      <main><h1>Overview</h1></main>
    </>
  )
}

async function mount(block?: boolean) {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<Page block={block} />) })
}
const panel = () => host.querySelector<HTMLDivElement>('[data-stats-popover]')
const press = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }) }

for (const block of [false, true]) {
  // happy-dom has no layout, so "nothing moves" is asserted as its cause: the surface is out of the
  // flow (absolute) and the page's own content is untouched.
  test(`opening draws over the page and leaves the content alone (block=${Boolean(block)})`, async () => {
    await mount(block)
    const content = host.querySelector('main')!.outerHTML
    expect(panel()).toBeNull()
    await press(host.querySelector('button')!)
    expect(panel()!.style.position).toBe('absolute')
    expect(host.querySelector('main')!.outerHTML).toBe(content)
  })
}

test('a press outside and Escape close it, a press inside does not', async () => {
  await mount()
  const down = async (el: Element) => {
    await act(async () => { el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })) })
  }
  await press(host.querySelector('button')!)
  await down(panel()!.querySelector('span')!)
  expect(panel()).not.toBeNull()
  await down(host.querySelector('h1')!)
  expect(panel()).toBeNull()
  await press(host.querySelector('button')!)
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(panel()).toBeNull()
})
