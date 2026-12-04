/**
 * A `window` for tests that render viewport-aware components with `renderToStaticMarkup`.
 *
 * `bun test` runs every file in ONE process and in filesystem order, so a file that ran earlier may have
 * left `window` behind as a KEY holding `undefined` (or a bare object with no viewport). Deciding "is there a
 * DOM" with `'window' in globalThis` then answers yes, nothing is installed, and the render throws
 * `undefined is not an object (evaluating 'window.innerWidth')` — only on a runner whose directory order puts
 * that file first. So the test asks the question it actually needs answered — does `window` have a viewport —
 * installs a stand-in when it does not, and puts back EXACTLY what was there (descriptor included).
 */
export type WindowStub = { restore: () => void }

export function installWindowStub(extra: Record<string, unknown> = {}): WindowStub {
  const g = globalThis as Record<string, unknown>
  const current = g.window as { innerWidth?: unknown } | undefined
  if (current && typeof current === 'object' && typeof current.innerWidth === 'number') return { restore: () => {} }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true, writable: true, enumerable: true,
    value: {
      innerWidth: 390,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {}, removeEventListener() {},
      ...extra,
    },
  })
  return {
    restore: () => {
      if (before) Object.defineProperty(globalThis, 'window', before)
      else delete g.window
    },
  }
}
