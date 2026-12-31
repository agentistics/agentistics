import { expect, test } from 'bun:test'
import { HARNESS_ORDER } from '@agentistics/core'
import { ALL_DRIVERS } from './index'
import { chatHarnessStatus } from '../chat-harnesses'
import { availableHarnesses } from '../sessions/harness-available'
import { HARNESS_INSTALLERS } from '../sessions/harness-install-plan'

test('chat settings retain only usable chat drivers, while catalog shares fleet installation detection', async () => {
  const chat = await chatHarnessStatus()
  expect(chat.map(h => h.id)).toEqual(ALL_DRIVERS.map(d => d.id))
  const catalog = await chatHarnessStatus(true)
  expect(catalog.map(h => h.id)).toEqual(HARNESS_ORDER)
  const detection = availableHarnesses()
  for (const h of catalog) {
    expect(h.installed).toBe(!detection.blind && detection.ids.includes(h.id))
    expect(h.canInstall).toBe(Object.hasOwn(HARNESS_INSTALLERS, h.id))
    if (!h.canInstall) expect(h.setup.docUrl).toMatch(/^https:\/\//)
    if (!ALL_DRIVERS.some(d => d.id === h.id)) expect(h.ready).toBe(false)
  }
}, 20_000)

test('the catalog lists every harness as installable on unix, and says which have a Nay chat driver', async () => {
  const catalog = await chatHarnessStatus(true)
  for (const h of catalog) {
    const hasDriver = ALL_DRIVERS.some(d => d.id === h.id)
    expect(h.chat).toBe(hasDriver)
    expect(h.authKnown).toBe(hasDriver)
    expect(h.canInstall).toBe(true)
    expect(h.setup.docUrl).toMatch(/^https:\/\//)
  }
  for (const id of ['kimi', 'antigravity', 'hermes', 'opencode']) expect(catalog.find(h => h.id === id)?.chat).toBe(false)
  // The web cannot compose the managed folder: the row states it, and only for a managed install.
  expect(catalog.filter(h => h.installDir).map(h => [h.id, h.installDir])).toEqual([['hermes', '~/.agentistics/harnesses/hermes']])
})
