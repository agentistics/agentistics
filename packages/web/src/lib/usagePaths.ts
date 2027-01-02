/**
 * The three pages of the Usage area (USO.TRES-PAGINAS): metrics, accounts & assistants, account
 * schedule. Every link into them is built here.
 */
export const usagePath = '/usage'
export const accountsPath = '/usage/accounts'
export const schedulePath = '/usage/schedule'

/** The schedule page with one account already picked (`harness:id`, the row key's identity). */
export const scheduleLink = (harness: string, accountId: string): string =>
  `${schedulePath}?account=${encodeURIComponent(`${harness}:${accountId}`)}`
