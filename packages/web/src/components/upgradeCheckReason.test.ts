import { describe, expect, test } from 'bun:test'
import { probeFailureReason, type ProbeFailureKind } from '../../../server/server/upgrade-progress'
import { UPDATE_STRINGS, ut } from '../lib/updateI18n'
import { failureAction, failureReason } from './UpgradeOverlay'

const KINDS: ProbeFailureKind[] = ['spawn', 'timeout', 'signal', 'exit', 'silent', 'version']
const recorded = (kind: ProbeFailureKind) => probeFailureReason(
  // A stderr line full of the words the other labels look for must not steer the sentence.
  { ok: false, found: null, attempts: 3, failure: { kind, detail: 'download server EACCES restart', ms: 1 } },
  '9.9.9',
)

describe('a downloaded version that failed its check', () => {
  test('is worded plainly in both languages, without the internet', () => {
    for (const lang of ['pt', 'en'] as const) {
      for (const kind of KINDS) {
        expect(failureReason(lang, recorded(kind))).toBe(UPDATE_STRINGS[lang][`loader.check_${kind}`])
        expect(failureAction(lang, recorded(kind))).toBe(ut(lang, 'loader.failure_action'))
        expect(failureReason(lang, recorded(kind))).not.toMatch(/internet|--version/i)
      }
    }
  })

  test('the internet is named when the download itself failed', () => {
    for (const reason of ['download failed: HTTP 503', 'download interrupted: ECONNRESET', 'downloaded file is only 12 bytes (expected > 4)', 'version check failed']) {
      expect(failureAction('pt', reason)).toBe(ut('pt', 'loader.action_network'))
    }
  })
})
