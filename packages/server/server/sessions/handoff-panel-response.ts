/**
 * The HTTP answer of `GET /api/sessions/:id/handoff-panel`. A session with no leader has no panel: that is an empty
 * state (200 `{ absent: true }`), never a 404 the console logs every poll. Its own module so the route is callable.
 */
export function handoffPanelResponse(panel: unknown | null | undefined, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(panel ?? { absent: true }), {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}
