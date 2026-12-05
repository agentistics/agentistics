/** Pure: the redaction and the cap of the UI updater's log. The supervisor lives in `upgrade-web.ts`. */
import { homedir } from 'node:os'
import { sanitizeUpgradeText } from './upgrade-progress'

export const UPGRADE_LOG_LIMIT = 256 * 1024
export function sanitizeUpgradeLog(text: string, home = homedir()): string {
  return sanitizeUpgradeText(text, home)
}
export function boundedUpgradeLog(old: string, next: string, limit = UPGRADE_LOG_LIMIT): string {
  return Buffer.from(old + next).subarray(-limit).toString('utf8').replace(/^\uFFFD/, '')
}
export function createUpgradeLogFilter(home = homedir()): (line: string) => string {
  let privateKey = false
  return line => {
    if (/-----BEGIN[^-]*PRIVATE KEY-----/.test(line)) privateKey = true
    if (privateKey) {
      if (/-----END[^-]*PRIVATE KEY-----/.test(line)) privateKey = false
      return '[REDACTED]\n'
    }
    return sanitizeUpgradeLog(line, home)
  }
}
