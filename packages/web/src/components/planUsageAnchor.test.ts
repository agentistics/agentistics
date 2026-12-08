import { describe, expect, test } from 'bun:test'
import { anchorAbove } from './PlanUsageFootButton'

// Boxes measured in the app: the sessions sidebar is 358px (area rail + list) open and 134px collapsed.
const open = { btn: { left: 85, right: 339, top: 809 }, aside: { left: 0, right: 358 } }
const collapsed = { btn: { left: 83, right: 117, top: 853 }, aside: { left: 0, right: 134 } }

describe('anchorAbove — the plan-usage popover is born from its footer button', () => {
  test('desktop: right above the button, inside the sidebar, never over the conversation', () => {
    const p = anchorAbove(open.btn, open.aside, 1440, 900)
    expect(900 - p.bottom).toBe(809 - 6) // its bottom edge sits just above the button
    expect(p.left).toBeGreaterThanOrEqual(0)
    expect(p.left + p.width).toBeLessThanOrEqual(358)
    expect(p.originX).toBe(212 - p.left) // grows from the button's centre
  })

  test('a wide sidebar: the popup keeps its own width and lines up with the button', () => {
    const p = anchorAbove({ left: 85, right: 560, top: 809 }, { left: 0, right: 590 }, 1440, 900)
    expect(p.width).toBe(364)
    expect(p.left).toBe(85)
  })

  test('collapsed sidebar: anchored on the button, readable, on screen', () => {
    const p = anchorAbove(collapsed.btn, collapsed.aside, 1024, 900)
    expect(p.left).toBe(83)
    expect(p.width).toBe(364)
    expect(900 - p.bottom).toBe(853 - 6)
  })

  test('its height never outgrows the room above the button, and is capped at 560', () => {
    expect(anchorAbove(open.btn, open.aside, 1440, 900).maxHeight).toBe(560)
    expect(anchorAbove({ ...open.btn, top: 409 }, open.aside, 1440, 500).maxHeight).toBe(395)
  })

  test('a 390px window: a full-width sheet above the button', () => {
    const p = anchorAbove({ left: 20, right: 54, top: 700 }, null, 390, 800)
    expect(p.left).toBe(12)
    expect(p.left + p.width).toBe(390 - 12)
    expect(800 - p.bottom).toBe(694)
  })
})
