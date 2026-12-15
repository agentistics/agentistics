import { expect, test } from 'bun:test'
import { promptEligibility } from './prompt-eligibility'

const running = (row: { state?: string }) => row.state === 'working' || row.state === 'waiting' || row.state === 'waiting-approval'

test('an external continuation is written only on the explicit gesture, never by a background pass', () => {
  const row = { state: 'working' }
  expect(promptEligibility({ external: true, explicit: false, row, running })).toBe(false)
  expect(promptEligibility({ external: true, explicit: true, row, running })).toBe(true)
  expect(promptEligibility({ external: true, explicit: false, row: undefined, running })).toBe(false)
})

test('a dialog open is never answered by a queued prompt, and a finished row is reported ended', () => {
  expect(promptEligibility({ external: false, explicit: true, row: { state: 'waiting-approval' }, running }))
    .toMatchObject({ ready: false, ended: false })
  expect(promptEligibility({ external: false, explicit: true, row: { state: 'working', approvalLines: ['1. Yes'] }, running }))
    .toMatchObject({ ready: false })
  expect(promptEligibility({ external: false, explicit: true, row: { state: 'exited' }, running })).toMatchObject({ ready: false, ended: true })
  expect(promptEligibility({ external: false, explicit: true, row: { state: 'working' }, running, conversationId: 'c1' }))
    .toEqual({ ready: true, ended: false, conversationId: 'c1' })
})

test('an unknown row is "not known yet", never "ended"', () => {
  expect(promptEligibility({ external: false, explicit: true, row: null, running })).toBe(false)
})
