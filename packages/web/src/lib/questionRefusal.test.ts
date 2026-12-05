import { describe, expect, test } from 'bun:test'
import { cardAnswersHere, cardRetiresRefusal } from './questionRefusal'

describe('cardAnswersHere', () => {
  const approve = { action: 'approve', enabled: true }
  test('option buttons answer here, unless the harness has no verified way to pick one', () => {
    expect(cardAnswersHere({ dialogOptions: [1, 2], verbs: [] })).toBe(true)
    expect(cardAnswersHere({ dialogOptions: [1, 2], chooseBlind: 'attach', verbs: [approve] })).toBe(false)
  })
  test('with no options, only an enabled confirm button answers here', () => {
    expect(cardAnswersHere({ verbs: [approve] })).toBe(true)
    expect(cardAnswersHere({ verbs: [{ action: 'approve', enabled: false }] })).toBe(false)
    expect(cardAnswersHere({ dialogBlind: 'cannot read it', verbs: [approve] })).toBe(false)
  })
})

describe('cardRetiresRefusal', () => {
  test('a "question open" refusal is retired once the card shows', () => {
    expect(cardRetiresRefusal(true, 'prompt')).toBe(true)
  })
  test('it stays while no card is drawn (the refusal is the only thing saying why)', () => {
    expect(cardRetiresRefusal(false, 'prompt')).toBe(false)
  })
  test('an ended session keeps its Reopen offer whatever is on screen', () => {
    expect(cardRetiresRefusal(true, 'ended')).toBe(false)
    expect(cardRetiresRefusal(true, null)).toBe(false)
  })
})
