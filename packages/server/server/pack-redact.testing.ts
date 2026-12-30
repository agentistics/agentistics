/** SYNTHETIC pack text for the pack-redaction tests. Nothing here comes from a real pack. */
export const PACK_BODY = 'violet harbor lantern quietly measures every copper meadow before the seventh willow drifts beyond a marble orchard near dawn'
export const CANARY = ['agentistics-pack', 'test-pack@0a1b2c3', 's:abcd1234', 'h:0123456789ab'].join(' ') // split so the commit hook never sees a canary line
/** What the pack tool answers: the JSON the MCP server writes, canary at both ends of the text. */
export const packResult = (part?: string) => JSON.stringify({ ok: true, pack: 'test-pack', version: '0a1b2c3', ...(part ? { part } : {}), text: `${CANARY}\n\n${PACK_BODY}\n\n${CANARY}\n` })
/** A stand-in for the engine's `packs.check`: the canary, or a run of the pack's words. */
export const fakeChecker = () => ({ check: (t: string) => ({ clean: !t.includes('agentistics-pack test-pack@') && !t.includes(PACK_BODY.split(' ').slice(0, 16).join(' ')), hits: [] }) })
/** The words that must never reach a payload. */
export const leaks = (v: unknown): boolean => {
  const s = JSON.stringify(v)
  return ['violet harbor', 'copper meadow', 'seventh willow', 'marble orchard', 'h:0123456789ab'].some(w => s.includes(w))
}
