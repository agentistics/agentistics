import { describe, expect, test } from 'bun:test'
import { isSubsetPayload } from './subsetPayload'

describe('isSubsetPayload — which partial payloads no total may be computed from', () => {
  test('both first-screen subsets are subsets', () => {
    expect(isSubsetPayload({ partial: true, partialReason: 'slim' })).toBe(true)
    expect(isSubsetPayload({ partial: true, partialReason: 'quick' })).toBe(true)
  })
  test('a previous run\'s full build is not, and neither is a full payload or nothing', () => {
    expect(isSubsetPayload({ partial: true, partialReason: 'snapshot' })).toBe(false)
    expect(isSubsetPayload({ partial: true })).toBe(false)
    expect(isSubsetPayload({ partial: false, partialReason: 'slim' })).toBe(false)
    expect(isSubsetPayload({})).toBe(false)
    expect(isSubsetPayload(null)).toBe(false)
    expect(isSubsetPayload(undefined)).toBe(false)
  })
})
