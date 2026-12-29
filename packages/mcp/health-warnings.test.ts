import { expect, test } from 'bun:test'
import { localizeHealthIssue, type HealthIssue } from '@agentistics/core'
import { analyzeTailnetMtu } from '../server/server/tailnet-mtu'
import { healthWarningsOf, withHealthWarnings } from './health-warnings'
import { StaleAnswer, toolText, withStaleNote } from './stale-note'

function tailnetIssue(): HealthIssue {
  const issues: HealthIssue[] = []
  analyzeTailnetMtu({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } }, issues)
  return issues[0]!
}

test('MCP and the warnings panel read the same words (title, description, guide), both languages', () => {
  const issue = tailnetIssue()
  const [w] = healthWarningsOf({ healthIssues: [issue] })
  expect(w!.id).toBe('tailnet-mtu-fragments')
  expect(w!.severity).toBe('warning')
  // The panel calls localizeHealthIssue(issue, lang): the MCP payload is that very output.
  expect(w!.en).toEqual(localizeHealthIssue(issue, 'en'))
  expect(w!.pt).toEqual(localizeHealthIssue(issue, 'pt'))
  expect(w!.en.guide).toContain('TS_DEBUG_MTU=1220')
  expect(w!.pt.guide).toContain('sudo')
})

test('a summary answer gains healthWarnings; an issue with no pt reads the same in both languages', () => {
  const plain: HealthIssue = { id: 'x', severity: 'info', title: 'T', description: 'D', guide: 'G' }
  const out = withHealthWarnings({ totalSessions: 3 }, { healthIssues: [plain, { ...plain, id: 'fixed', auto_fixed: true }] }) as any
  expect(out.totalSessions).toBe(3)
  expect(out.healthWarnings).toHaveLength(1)
  expect(out.healthWarnings[0].pt).toEqual(out.healthWarnings[0].en)
})

test('final tool output, fresh path: metrics stay at the root, healthWarnings is added, one block', () => {
  const out = toolText(withHealthWarnings({ totalSessions: 3, harness: 'claude' }, { healthIssues: [tailnetIssue()] }))
  expect(out.content).toHaveLength(1)
  const body = JSON.parse(out.content[0]!.text)
  expect(body.totalSessions).toBe(3)
  expect(body.harness).toBe('claude')
  expect(body.healthWarnings[0].id).toBe('tailnet-mtu-fragments')
})

test('final tool output, stale path: metrics at the root of block 1, the note alone in block 2', () => {
  const stale = withStaleNote({ totalSessions: 3, estimatedCostUSD: 1.5 }, { stale: true, staleBuiltAt: 'T' })
  expect(stale).toBeInstanceOf(StaleAnswer)
  const out = toolText(withHealthWarnings(stale, { healthIssues: [tailnetIssue()] }))
  expect(out.content).toHaveLength(2)
  const body = JSON.parse(out.content[0]!.text)
  expect(body.totalSessions).toBe(3)
  expect(body.estimatedCostUSD).toBe(1.5)
  expect(body.value).toBeUndefined()
  expect(body.note).toBeUndefined()
  expect(body.healthWarnings[0].id).toBe('tailnet-mtu-fragments')
  expect(out.content[1]!.text).toBe((stale as StaleAnswer).note)
  expect(out.content[1]!.text).not.toContain('healthWarnings')
})

test('no data or a non-object answer is left alone', () => {
  expect(healthWarningsOf(null)).toEqual([])
  expect(withHealthWarnings('text', {})).toBe('text')
  expect((withHealthWarnings({ a: 1 }, null) as any).healthWarnings).toEqual([])
})
