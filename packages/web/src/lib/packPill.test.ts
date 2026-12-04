import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packPillPosition } from './packPill'
import { groupConsecutive, type TurnLike } from './toolActivity'

const u = (text: string): TurnLike => ({ role: 'user', text })
const said = (text: string): TurnLike => ({ role: 'assistant', text })
const tool = (name: string): TurnLike => ({ role: 'assistant', text: '', tools: [{ name, ref: name }] })
const load = tool('mcp__agentistics__agentistics_x_pack_load')
const progress = tool('mcp__agentistics__agentistics_x_pack_progress')

describe('packPillPosition — a pack loaded through MCP shows its pill though the turns only used tools', () => {
  test('activity line on: the last turn is tool-only → after the tool run holding it', () => {
    const turns = [u('brief'), said('on it'), load, progress]
    const items = groupConsecutive(turns)
    expect(items.map(i => i.type)).toEqual(['turn', 'turn', 'activity'])
    expect(packPillPosition(items, 3, 0)).toBe(2)
  })
  test('activity line on: nothing said at all, only the load', () => {
    const items = groupConsecutive([u('brief'), load])
    expect(packPillPosition(items, 1, 0)).toBe(1)
  })
  test('activity line on: a later message of the person stays under the pill', () => {
    const items = groupConsecutive([u('brief'), load, progress, u('and now?')])
    expect(packPillPosition(items, 2, 0)).toBe(1)
  })
  test('activity line on: a last turn that said something keeps the pill right under it', () => {
    const items = groupConsecutive([u('brief'), load, said('done')])
    expect(packPillPosition(items, 2, 0)).toBe(2)
  })
  test('the position is relative to the rendered window', () => {
    const turns = [u('old'), said('old'), u('brief'), load]
    expect(packPillPosition(groupConsecutive(turns.slice(2)), 3, 2)).toBe(1)
  })
  test('activity line off: the rendered list is one item per turn', () => {
    expect(packPillPosition(null, 3, 0)).toBe(3)
    expect(packPillPosition(null, 3, 2)).toBe(1)
  })
  test('no assistant turn, or one before the window: nowhere', () => {
    expect(packPillPosition(null, -1, 0)).toBeNull()
    expect(packPillPosition(groupConsecutive([u('x')]), -1, 0)).toBeNull()
    expect(packPillPosition(null, 1, 2)).toBeNull()
  })
})

describe('SessionChat places the pill in the rendered LIST, never inside a turn’s own render', () => {
  const src = readFileSync(join(import.meta.dir, '../components/sessions/SessionChat.tsx'), 'utf8')
  const start = src.indexOf('const renderTurn =')
  // Up to the next statement after renderTurn: its body may close with any indentation.
  const end = src.indexOf('const packPillAt =', start)
  const renderTurn = src.slice(start, end)
  test('renderTurn is sliced on its own', () => { expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start) })
  test('renderTurn draws no pill', () => {
    expect(src).toContain('<PackRunPill')
    expect(renderTurn).not.toContain('<PackRunPill')
    expect(renderTurn).not.toContain('{packPills}')
  })
  test('both render paths (activity line on and off) draw it at packPillAt', () => {
    expect(src).toContain('packPillPosition(chatActivityOn ? activityItems : null, lastAssistantAt, firstShown)')
    expect(src).toContain('k === packPillAt ?')
    expect(src).toContain('j === packPillAt ?')
  })
})
