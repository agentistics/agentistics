/**
 * Board sync, client side (05-board-sync 0.2.2). Phase 1: the local book + sidecar (M1), local → wire (M2), wire → local (M3).
 * Phase 2 (outbox, push/pull loop) and phase 3 (adoption, lifecycle, rules) build on this surface and take their disk access
 * by injection: nothing under this directory may import `task-store` or `durable-file` (doors.lint admits no new importer).
 */
export * from './wire'
export * from './local'
export * from './context'
export * from './ids'
export * from './paths'
export * from './text'
export * from './book'
export * from './project'
export * from './ops'
export * from './apply'
export * from './outbox'
export * from './adopt'
export * from './pull'
export * from './loop'
