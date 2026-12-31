import { expect, test } from 'bun:test'
import { deliveriesOf } from './task-deliveries'

const at = '2026-12-10T12:00:00.000Z'

test('subtasks count, groups do not, a split task does not count itself, open work is absent', () => {
  const out = deliveriesOf(
    [
      { id: 't1', title: 'Split', status: 'done', deliveredAt: at },
      { id: 't2', title: 'Whole', status: 'done', deliveredAt: at },
      { id: 't3', title: 'Open', status: 'in_progress' },
      { id: 't4', title: 'Reopened', status: 'in_progress', deliveredAt: at },
    ],
    [
      { taskId: 't1', title: 'group', status: 'done', deliveredAt: at, isGroup: true },
      { taskId: 't1', title: 'member', status: 'done', deliveredAt: at },
      { taskId: 't1', title: 'waiting', status: 'todo' },
      { taskId: 'gone', title: 'orphan', status: 'done', deliveredAt: at },
    ],
  )
  expect(out).toEqual([{ at, title: 'member', task: 'Split' }, { at, title: 'Whole', task: 'Whole' }])
})
