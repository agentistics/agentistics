import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync(join(import.meta.dir, 'SessionChat.tsx'), 'utf8')

function body(start: string, end: string): string {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a)
  expect(a).toBeGreaterThan(-1)
  expect(b).toBeGreaterThan(a)
  return source.slice(a, b)
}

describe('SessionChat secret composer guard', () => {
  test('blocks pre-delivery until the person explicitly approves this exact composed text', () => {
    const send = body('async function sendComposed(', '  // Hooks stay ABOVE')
    const guard = send.indexOf('if (secret.detected && secretApprovedRef.current !== composed)')
    const delivery = send.indexOf('const out = answeringNow && answering')
    expect(guard).toBeGreaterThan(-1)
    expect(delivery).toBeGreaterThan(guard)
    expect(send.slice(guard, delivery)).toContain('return false')
    expect(send.slice(guard, delivery)).toContain('setSecretApprovedFor(null)')
  })

  test('clears approval after successful delivery, including a resend of the same text', () => {
    const send = body('async function sendComposed(', '  // Hooks stay ABOVE')
    const success = send.indexOf('if (out.ok) {')
    expect(success).toBeGreaterThan(-1)
    const reset = send.indexOf('secretApprovedRef.current = null', success)
    expect(reset).toBeGreaterThan(success)
    expect(reset).toBeLessThan(send.indexOf('return true', success))
  })

  test('Store in the Vault changes route without clearing the persisted draft', () => {
    const store = source.slice(source.indexOf('onStore={() =>', source.indexOf('ComposerSecretWarning')))
    expect(store).toContain("window.history.pushState({}, '', '/vault')")
    expect(store).toContain("window.dispatchEvent(new PopStateEvent('popstate'))")
    expect(store).not.toContain('setDraft(\'\')')
    expect(store).not.toContain('sessionScratch.clearDraft')
  })
})
