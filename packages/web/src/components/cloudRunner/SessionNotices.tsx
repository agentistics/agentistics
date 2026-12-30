/** RN.12 · the list-level banners (slots, queue, cap, beta, expired, paused, downgrade, payment) and the slot card. */
import { AlertTriangle, Clock, Download, Info, Monitor, Pause, Users } from 'lucide-react'
import { Button } from '../../pages/settings/primitives'
import { cloudState, isDowngrade, type CloudData, type CloudSession } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'
import { Note, SlotsCard, sessionName, type SlotItem } from './parts'

export interface ListActions {
  onRunLocal: () => void
  onLeaveQueue: (id: string) => void
  onSuspend: (id: string) => void
  onTakeAll: () => void
  onTake: (id: string) => void
  onRetry: () => void
  onPlans: () => void
  onPayment: () => void
}

export function ListBanner({ lang, data, actions }: { lang: CRLang; data: CloudData; actions: ListActions }) {
  const state = cloudState(data)
  const { sessions, nuvem } = data
  const queued = sessions.find(s => s.state === 'queued')
  const local = <Button kind="primary" onClick={actions.onRunLocal}><Monitor size={13} aria-hidden /> {crt('runOnMine', lang)}</Button>
  const leave = queued && <Button onClick={() => actions.onLeaveQueue(queued.id)}>{crt('leaveQueue', lang)}</Button>
  if (isDowngrade(data)) {
    return <Note tone="warn" icon={<Info size={15} />} actions={<>
      <Button kind="primary" onClick={actions.onPlans}>{crt('seePlans', lang)}</Button>
      <Button onClick={actions.onTakeAll}><Download size={13} aria-hidden /> {crt('takeAll', lang)}</Button>
    </>}>{crt('downgrade', lang)}</Note>
  }
  if (state === 'error' || data.listFailed) {
    return <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />} actions={<Button onClick={actions.onRetry}>{crt('retry', lang)}</Button>}>
      {crt(data.listFailed ? 'listFailed' : 'readFailed', lang)}
    </Note>
  }
  if (state === 'paused') return <Note tone="warn" icon={<Pause size={15} />} actions={local}>{crt('pausedList', lang)}</Note>
  if (state === 'nopay') {
    return <Note tone="warn" icon={<Clock size={15} />} actions={<>
      <Button onClick={actions.onPayment}>{crt('seePayment', lang)}</Button>{local}
    </>}>{crt('noPayment', lang)}</Note>
  }
  if (!queued) return null
  if (queued.kind === 'resume') {
    return <Note tone="warn" icon={<Clock size={15} />} actions={<Button onClick={() => actions.onTake(queued.id)}><Download size={13} aria-hidden /> {crt('takeToMine', lang)}</Button>}>
      {crt('resumeQueue', lang, { position: queued.position ?? 1 })}
    </Note>
  }
  if (state === 'cap' && nuvem) {
    const mine = sessions.find(s => s.state === 'active')
    return <Note tone="warn" icon={<Users size={15} />} actions={<>
      {mine && <Button onClick={() => actions.onSuspend(mine.id)}>{crt('suspendMine', lang)}</Button>}{local}
    </>}>{crt('atCap', lang, { count: nuvem.mine, pool: nuvem.pool, rest: Math.max(0, nuvem.pool - nuvem.mine) })}</Note>
  }
  if (state === 'betafull') return <Note tone="warn" icon={<Users size={15} />} actions={<>{local}{leave}</>}>{crt('betaFull', lang)}</Note>
  return <Note tone="warn" icon={<Clock size={15} />} actions={<>{local}{leave}</>}>{crt('queueFull', lang, { position: queued.position ?? 1 })}</Note>
}

/** The slots card: mine by name, the rest of the workspace's as another person's, the free ones last. */
export function WorkspaceSlots({ lang, data }: { lang: CRLang; data: CloudData }) {
  const nuvem = data.nuvem
  if (!nuvem || nuvem.pool <= 0) return null
  const mine = data.sessions.filter(s => s.state === 'active')
  const items: SlotItem[] = mine.map(s => ({ title: sessionName(s), sub: crt('running', lang) }))
  for (let i = items.length; i < nuvem.poolUsed; i++) items.push({ title: crt('busy', lang), sub: crt('teamSession', lang) })
  const queued = nuvem.queued
  return <SlotsCard lang={lang} pool={nuvem.pool} items={items} freeSub={nuvem.pool > nuvem.perPerson ? crt('freeForTeam', lang) : undefined}
    footer={queued > 0 ? crt('slotsUsedLine', lang, { used: nuvem.poolUsed, total: nuvem.pool, queued }) : crt('slotsFoot', lang)} />
}

export const expiredSessions = (sessions: CloudSession[]): CloudSession[] => sessions.filter(s => s.state === 'canceled' && s.reason === 'queue_timeout')
