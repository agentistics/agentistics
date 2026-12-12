/** SHA-256 hex of a UTF-8 string (05 §1.1 `legacy-` and `reg:` ids). node:crypto: the server side has it. */
import { createHash } from 'node:crypto'

export const sha256Hex = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex')
