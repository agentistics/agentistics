import React from 'react'
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionMeta } from '@agentistics/core'
import { ToolMetricsPanel } from './ToolMetricsPanel'
import { TopBoards } from './TopBoards'
import { SessionDrilldownBody } from './SessionDrilldown'
import { PDFContent, type PDFContentProps } from './PDFExportModal'
import { blendedCostPerToken } from '../hooks/useData'

const mcp = 'mcp__agentistics__agentistics_task_comment'
const names = { exec_command: 3, Bash: 2, [mcp]: 1 }
const textOf = (html: string) => html.replace(/<[^>]*>/g, '')

function atWidth(width: number, render: () => void) {
  const root = globalThis as { window?: unknown }
  const previous = root.window
  root.window = { innerWidth: width }
  try { render() } finally {
    if (previous === undefined) delete root.window
    else root.window = previous
  }
}

for (const lang of ['pt', 'en'] as const) {
  const command = lang === 'pt' ? 'Comando' : 'Command'
  const comment = lang === 'pt' ? 'agentistics · Comentário na tarefa' : 'agentistics · Task comment'

  for (const width of [390, 1440]) {
    test(`session drilldown localizes tools while preserving raw-key counts, tokens and order (${lang}, ${width}px)`, () => atWidth(width, () => {
      const session = {
        session_id: 'tool-session', harness: 'codex', project_path: '/repo',
        start_time: '2026-12-20T12:00:00', model: 'gpt-5',
        input_tokens: 10, output_tokens: 5,
        // Deliberately insert out of count order. Bash and exec_command share a label.
        tool_counts: { [mcp]: 1, Bash: 2, exec_command: 3 },
        tool_output_tokens: { exec_command: 30, Bash: 20, [mcp]: 10 },
      } as unknown as SessionMeta
      const html = renderToStaticMarkup(<SessionDrilldownBody session={session}
        globalModelUsage={{}} lang={lang} currency="USD" brlRate={5} />)
      const text = textOf(html)
      expect(text).toContain(lang === 'pt' ? 'Uso de ferramentas' : 'Tool usage')
      expect(text).toContain(`${command}3×30 tkn${command}2×20 tkn${comment}1×10 tkn`)
      expect(text.split(command).length - 1).toBe(2)
      expect(text).not.toContain('exec_command')
      expect(text).not.toContain(mcp)
      for (const name of ['exec_command', 'Bash', mcp]) {
        expect(html.split(`title="${name}"`).length - 1).toBe(1)
      }
      expect(html.indexOf('title="exec_command"')).toBeLessThan(html.indexOf('title="Bash"'))
      expect(html.indexOf('title="Bash"')).toBeLessThan(html.indexOf(`title="${mcp}"`))
    }))
  }

  for (const width of [390, 1440]) for (const mode of ['calls', 'tokens'] as const) {
    test(`tool metrics show localized names without merging raw keys (${lang}, ${width}px, ${mode})`, () => atWidth(width, () => {
      const html = renderToStaticMarkup(<ToolMetricsPanel lang={lang} forcedMode={mode}
        toolCounts={names} toolOutputTokens={names} agentFileReads={{ 'my-agent_notes.md': 4 }} />)
      const text = textOf(html)
      // exec_command and Bash share a label, but keep separate values, shares and rows.
      expect(text.split(command).length - 1).toBe(2)
      expect(text).toContain(comment)
      expect(text).toContain('3(50%)')
      expect(text).toContain('2(33%)')
      expect(text).toContain('1(17%)')
      expect(text).not.toContain('exec_command')
      expect(text).not.toContain(mcp)
      expect(html).toContain('title="exec_command"')
      expect(html).toContain(`title="${mcp}"`)
      // These keys are instruction FILE names (useData.agentFileReads), not tool names.
      expect(text).toContain('my-agent_notes.md')
    }))
  }

  for (const width of [390, 1440]) for (const [name, label] of [['exec_command', command], [mcp, comment]] as const) {
    test(`home rankings beside peak hours translate period and last-day tool (${lang}, ${width}px, ${name})`, () => atWidth(width, () => {
      const session = {
        session_id: 'tool-session', harness: 'codex', project_path: '/repo',
        start_time: '2026-12-20T12:00:00', model: 'gpt-5',
        input_tokens: 10, output_tokens: 5, message_hours: [12], tool_counts: { [name]: 1 },
      } as unknown as SessionMeta
      const html = renderToStaticMarkup(<TopBoards sessions={[session]} lang={lang} currency="USD" brlRate={5} />)
      const text = textOf(html)
      expect(text).toContain(lang === 'pt' ? 'Horários de pico' : 'Peak hours')
      expect(text.split(label).length - 1).toBe(2)
      expect(text).toContain(lang === 'pt' ? `20/12:${label}1×` : `Dec 20:${label}1×`)
      expect(text).toContain(`${label}1×100%`)
      expect(text).not.toContain(name)
      expect(html.split(`title="${name}"`).length - 1).toBe(2)
    }))
  }

  test(`PDF tools use localized names and retain language names (${lang})`, () => {
    const derived = { toolCounts: names, langCounts: { 'some_language': 4 } } as unknown as PDFContentProps['derived']
    const html = renderToStaticMarkup(<PDFContent pdfTheme="light" sectionOrder={['tools']}
      derived={derived} pdfFilters={{ dateRange: 'all' } as PDFContentProps['pdfFilters']}
      lang={lang} currency="USD" brlRate={5} blendedRates={blendedCostPerToken({})} chartMetric="messages"
      chartOverlay={null} chartOverlayAll={false} logoDataUri="data:image/png;base64,AA==" />)
    const text = textOf(html)
    expect(text).toContain(`${command}3${command}2${comment}1`)
    expect(text).toContain('some_language4')
    expect(text).not.toContain('exec_command')
    expect(text).not.toContain(mcp)
    expect(html).toContain('title="exec_command"')
    expect(html).toContain(`title="${mcp}"`)
  })
}
