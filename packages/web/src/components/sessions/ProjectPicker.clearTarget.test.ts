import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The clear button is painted 28x28; `.ag-tap-icon::after` reaches `--ag-tap-grow` per side, so the
// phone target is 28 + 2 * grow. The default grow (7px) made 42x42; it must reach 44x44.
test('the picker clear button has a >= 44px phone target without painting 44px', () => {
  const src = readFileSync(join(import.meta.dir, 'ProjectPicker.tsx'), 'utf8')
  const at = src.indexOf("aria-label={pt ? 'Desfazer a escolha'")
  expect(at).toBeGreaterThan(0)
  const block = src.slice(at, src.indexOf('</button>', at))
  const painted = Number(/width:\s*(\d+)/.exec(block)?.[1])
  const grow = Number(/'--ag-tap-grow'[^:]*:\s*'(\d+)px'/.exec(block)?.[1])
  expect(painted).toBe(28)
  expect(painted + 2 * grow).toBeGreaterThanOrEqual(44)
})
