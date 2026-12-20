import { expect, test } from 'bun:test'
import { TEXT } from './calendarText'

test('the overdue word agrees with its count in pt and en', () => {
  expect(TEXT.overdueFor(1)).toEqual({ pt: 'atrasada', en: 'overdue' })
  expect(TEXT.overdueFor(2)).toEqual({ pt: 'atrasadas', en: 'overdue' })
  expect(TEXT.overdueFor(0).pt).toBe('atrasadas')
})
