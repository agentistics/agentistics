/** First path segments that name an HTTP route, never a file. Shared by redaction and signature. */
export const ROUTE_ROOTS: ReadonlySet<string> = new Set([
  'api', 'assets', 'static', 'public', '_next', '.well-known', 'health', 'healthz', 'metrics',
  'auth', 'oauth', 'login', 'logout', 'docs', 'graphql', 'ws', 'v1', 'v2', 'v3',
])
