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

async function reply<T>(res: Response): Promise<HttpReply<T>> {
  const body = (await readCappedJson(res, BOARD_REPLY_MAX)) as T | undefined
  const retry = Number(res.headers.get('retry-after'))
  return { status: res.status, ...(body !== undefined ? { body } : {}), ...(Number.isFinite(retry) && retry > 0 ? { retryAfterS: retry } : {}) }
}

export function createCloudTransport(request: CloudRequest): BoardTransport {
  const send = async <T>(path: string, init?: RequestInit): Promise<HttpReply<T>> => {
    try {
      return await reply<T>(await request(path, init))
    } catch (err) {
      if (err instanceof Error && err.name === 'PairingRequiredError') return { status: 401 }
      throw err
    }
  }
  return {
    getBoard: () => send(PATHS.board),
    getChanges: q => send(`${PATHS.boardChanges}?cursor=${q.cursor}&limit=${q.limit}${q.full ? '&full=1' : ''}`),
    postOps: body => send(PATHS.boardOps, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }
}
