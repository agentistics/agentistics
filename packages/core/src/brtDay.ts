/**
 * brtDay.ts — PURE. The owner's day (America/Sao_Paulo, UTC-3, no daylight saving since 2019), apart so that the calendar
 * and the overdue rule can both read it without importing each other. `deliveryCalendar.ts` re-exports both names.
 */
export const BRT_OFFSET_MS = -3 * 3600_000

/** `yyyy-MM-dd` of an instant on the BRT clock. */
export function brtDay(ms: number): string { return new Date(ms + BRT_OFFSET_MS).toISOString().slice(0, 10) }
