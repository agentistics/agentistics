/**
 * A concrete path a route regex (`/^\/api\/x\/([^/]+)\/(a|b)$/`) matches: optional groups vanish, an alternation
 * takes its first branch, any other group becomes `x`. Anchored regexes only (`^…$`); an open-ended one
 * (`\/?`, `(\/|$)`, a character-class soup) is not a route table and is skipped (null).
 */
export function regexSample(literal: string): string | null {
  let s = literal
  s = s.replace(/\([^()]*\)\?/g, '')
  s = s.replace(/\((?:\?:)?([^()|]*)\|[^()]*\)/g, '$1')
  s = s.replace(/\([^()]*\)/g, 'x')
  s = s.replace(/\\\//g, '/').replace(/\.\+/g, 'x')
  return /^\/api\/[A-Za-z0-9/_.-]*$/.test(s) ? s : null
}
