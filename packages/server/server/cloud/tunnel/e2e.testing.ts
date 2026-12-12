import { randomBytes } from 'node:crypto'
export const newCh = () => randomBytes(16).toString('base64url')
