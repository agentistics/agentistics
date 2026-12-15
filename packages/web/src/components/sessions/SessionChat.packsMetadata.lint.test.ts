/**
 * J.7 P1 — the Agentiskills chips go with a prompt as METADATA (`packs: [ids]`), never as words in its text.
 * `promptActRequest` (lib/agentiskills.ts, unit-tested there) is the one builder; this pins SessionChat to it,
 * so a composer that typed the pack ids into the message (or dropped the field) fails here.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '../../lib/stripComments'

const source = stripComments(readFileSync(join(import.meta.dir, 'SessionChat.tsx'), 'utf8'))

describe('SessionChat sends the chosen packs as metadata', () => {
  test('the prompt goes through promptActRequest with the typed text and the kept chips', () => {
    expect(source).toContain('delivery.prepare(promptActRequest(session.id, full, taskRequest, sentPacks))')
    expect(source).toContain('await act(outgoing!)')
  })
  test('no hand-built prompt act carries the chips', () => {
    expect(source).not.toMatch(/action:\s*'prompt'[^\n]*\b(packs:|sentPacks|packChips)/)
  })
  test('the pack ids never reach the text', () => {
    // `sentPacks` is used only to build the request, to restore the chips after a failed send, and (PACKS.BALAO-PENDENTE)
    // as the local echo's chip METADATA — a map keyed by the text, never joined into it
    const uses = source.match(/\bsentPacks\b/g) ?? []
    expect(uses.length).toBe(6)
    expect(source).toContain('echoPacks.current.set(full, sentPacks)')
    expect(source).toMatch(/const sentPacks = answeringNow \? \[\] : keptChips\(packChips, packCatalog\.packs\)/)
    expect(source).toContain('setPackChips(sentPacks)')
    expect(source).not.toMatch(/\bfull\b[^\n]*\bsentPacks\b[^\n]*(join|map|`)/)
    expect(source).not.toMatch(/\$\{[^}]*\b(sentPacks|packChips)\b/)
  })
  test('EXT.OPEN: the "Continue" confirmation re-sends the chips the message carried, through promptActRequest', () => {
    // the confirm question keeps the chips with the words …
    expect(source).toContain('setContinueAsk({ message: out.message, text: full, packs: sentPacks })')
    // … and the one confirmed write carries them as metadata (red on r2: `{ …, text: continueAsk.text, confirm: true }`)
    const body = source.slice(source.indexOf('async function continueHere()'), source.indexOf('const promptList = useMemo'))
    expect(body).toContain('act(promptActRequest(session.id, continueAsk.text, { confirm: true as const }, continueAsk.packs))')
    expect(body).not.toMatch(/action:\s*'prompt'/)
  })
  test('rewind/edit: the message comes back WITH its chips, and the rewind carries their ids for the anchor', () => {
    const body = source.slice(source.indexOf('const restoreFrom = useCallback'), source.indexOf('const [sendNowRun'))
    expect(body).toContain('setPackChips(keptChips(entry.packs ?? [], packCatalog.packs))')
    expect(body).toContain("...(entry.packs?.length ? { packs: entry.packs } : {})")
    expect(body).not.toMatch(/text:[^\n]*packs/)
  })
})
