// The envelope v2 construction, isomorphic (browser-safe entry: WebCrypto backend only).
// The machine side imports `@agentistics/contract/envelope/node` for the node:crypto backend.
export * from './envelope-crypto.ts'
export { createWebCryptoBackend, generateViewerIdentity } from './backend-webcrypto.ts'
