/**
 * The loop's three machine calls over the Cloud client (05-board-sync §3.1): `GET /v1/machine/board`, `GET .../changes`, `POST
 * .../ops`. The DPoP proof, the token refresh and the base URL all live in `MachineClient.request`; this module only frames the
 * three requests and reads the answers, so it imports no client, no store and no socket.
 *
 * A network failure is a REJECTED promise (the loop turns it into `status: 0`). A machine that is not paired (or whose refresh
 * grant was revoked) is a 401: the loop parks as `unauthorized` instead of retrying in a tight loop.
 */
import { BOARD, PATHS } from '@agentistics/contract'
import type { BoardTransport, HttpReply } from './loop'
import { readCappedJson } from '../cloud/capped-body'

/** Most bytes read from one board answer: twice the contract's own request ceiling (`BOARD.maxBodyBytes`). Over it the call REJECTS (the loop backs off) and nothing is parsed. */
export const BOARD_REPLY_MAX = 2 * BOARD.maxBodyBytes

export type CloudRequest = (path: string, init?: RequestInit) => Promise<Response>

/**
 * A `/board/changes` page is cut by ENTITY COUNT, not by bytes (`limit` of them, each up to `maxOpBytes`), so a legal page of
 * 200 long comments is megabytes. The ceiling follows the page that was ASKED FOR (plus an envelope), so a legal page is never
 * refused and the cursor can never stick; memory stays bounded because nothing is inflated (see `cloudFetch`).
 */
export const BOARD_PAGE_ENVELOPE = 64 * 1024
/**
 * Per entity in an answer: an entity ACCUMULATES fields from many ops and each field wraps its value in `{v, rev, at, by}`, so one
 * can pass `maxOpBytes` (131.9 KiB measured with a 60 000-quote `detail`). `maxOpBytes` + 16 KiB covers it; anything past that is cut by halving the call (see loop.ts).
 */
export const BOARD_ENTITY_MAX = BOARD.maxOpBytes + 16 * 1024
const MAX_COUNT = Math.max(BOARD.maxPageSize, BOARD.maxOps)

/** Ceiling for an answer carrying `count` whole entities (a changes page of `limit`, or the results of a batch of `count` ops). Non-finite or < 1 reads as 1, > the contract's largest page as that page. */
export const boardEntitiesReplyMax = (count: number): number => {
  const n = Number.isFinite(count) ? Math.min(MAX_COUNT, Math.max(1, Math.floor(count))) : 1
  return Math.max(BOARD_REPLY_MAX, n * BOARD_ENTITY_MAX + BOARD_PAGE_ENVELOPE)
}
export const boardChangesReplyMax = boardEntitiesReplyMax

async function reply<T>(res: Response, max: number): Promise<HttpReply<T>> {
  const body = (await readCappedJson(res, max)) as T | undefined
  const retry = Number(res.headers.get('retry-after'))
  return { status: res.status, ...(body !== undefined ? { body } : {}), ...(Number.isFinite(retry) && retry > 0 ? { retryAfterS: retry } : {}) }
}

export function createCloudTransport(request: CloudRequest): BoardTransport {
  const send = async <T>(path: string, max: number, init?: RequestInit): Promise<HttpReply<T>> => {
    try {
      return await reply<T>(await request(path, init), max)
    } catch (err) {
      if (err instanceof Error && err.name === 'PairingRequiredError') return { status: 401 }
      throw err
    }
  }
  return {
    getBoard: () => send(PATHS.board, BOARD_REPLY_MAX),
    getChanges: q => send(`${PATHS.boardChanges}?cursor=${q.cursor}&limit=${q.limit}${q.full ? '&full=1' : ''}`, boardChangesReplyMax(q.limit)),
    // every result carries the whole entity it touched, so the answer grows with the OPS sent, not with the (small) request
    postOps: body => send(PATHS.boardOps, boardEntitiesReplyMax(body.ops.length), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }
}
