import type { HealthIssue } from './types'

/**
 * A health issue is composed on the server, which does not know which language the person reads. The
 * smallest seam: an issue MAY carry its Portuguese words in `pt`, and every surface (the warnings panel,
 * the MCP) reads the text through this ONE function, so they can never disagree about what it says.
 * An issue with no `pt` reads the same in both languages (every older issue).
 */
export type HealthIssueLang = 'pt' | 'en'

export interface HealthIssueText {
  title: string
  description: string
  guide?: string
}

export function localizeHealthIssue(issue: HealthIssue, lang: HealthIssueLang): HealthIssueText {
  const own: HealthIssueText = { title: issue.title, description: issue.description, ...(issue.guide ? { guide: issue.guide } : {}) }
  if (lang !== 'pt' || !issue.pt) return own
  const guide = issue.pt.guide ?? issue.guide
  return { title: issue.pt.title, description: issue.pt.description, ...(guide ? { guide } : {}) }
}
