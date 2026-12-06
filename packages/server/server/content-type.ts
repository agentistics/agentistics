/** content-type.ts — PURE, imports nothing: read by the build script `embed-dist.ts` and by the tests. */

/** The `Content-Type` of an embedded file, by extension. */
export function contentTypeOf(filename: string): string {
  if (filename.endsWith('.html')) return 'text/html; charset=utf-8'
  if (filename.endsWith('.js') || filename.endsWith('.mjs')) return 'application/javascript'
  if (filename.endsWith('.css')) return 'text/css'
  if (filename.endsWith('.json')) return 'application/json'
  if (filename.endsWith('.webmanifest')) return 'application/manifest+json'
  if (filename.endsWith('.svg')) return 'image/svg+xml'
  if (filename.endsWith('.png')) return 'image/png'
  if (filename.endsWith('.jpg') || filename.endsWith('.jpeg')) return 'image/jpeg'
  if (filename.endsWith('.ico')) return 'image/x-icon'
  if (filename.endsWith('.webp')) return 'image/webp'
  if (filename.endsWith('.mp4')) return 'video/mp4'
  if (filename.endsWith('.woff')) return 'font/woff'
  if (filename.endsWith('.woff2')) return 'font/woff2'
  if (filename.endsWith('.ttf')) return 'font/ttf'
  if (filename.endsWith('.txt')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}
