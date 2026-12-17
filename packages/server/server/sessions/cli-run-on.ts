import { resolve } from 'node:path'
import { initiateRunIntent, RUN_INTENT_TEXT, type RunIntentPorts } from '../cloud/run-intent'
import type { LoginEnv } from '../cloud/login-env'
import type { LadderMode } from '../cloud/tunnel/remote-open'
import { text as cloudText } from '../cloud-routes'

export interface RunOnPorts extends RunIntentPorts {
  lang: 'pt' | 'en'
  cwd: string
  loginEnv: LoginEnv
  openBrowser: (url: string) => Promise<boolean>
  out: (line: string) => void
  err: (line: string) => void
}

export function runOnHasDisplay({ platform, env }: LoginEnv): boolean {
  if (env.CI || env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return false
  return platform !== 'linux' || Boolean(env.DISPLAY)
}

export async function runOn(cmd: { kind: 'run-on'; harness: string; machine: string; cwd?: string; mode?: LadderMode }, ports: RunOnPorts): Promise<number> {
  const text = RUN_INTENT_TEXT[ports.lang]
  const modeNotice = (name: string, mode: LadderMode) => {
    const label = ports.lang === 'pt'
      ? ({ plan: 'Planejar', ask: 'Perguntar', 'accept-edits': 'Aceitar edições', bypass: 'Sem perguntas' } as const)[mode]
      : ({ plan: 'Plan', ask: 'Ask', 'accept-edits': 'Accept edits', bypass: 'Bypass' } as const)[mode]
    if (mode === 'plan') return ports.lang === 'pt' ? `Vai rodar em ${label}.` : `It will run in ${label}.`
    return ports.lang === 'pt'
      ? `Vai rodar em ${label} — o máximo que o ${cloudText(name, 80)} aceita de longe.`
      : `It will run in ${label} — the most ${cloudText(name, 80)} accepts remotely.`
  }
  try {
    const result = await initiateRunIntent({ machine: cmd.machine, harness: cmd.harness,
      projectId: resolve(ports.cwd, cmd.cwd ?? '.').replace(/[^a-zA-Z0-9]/g, '-'), ...(cmd.mode ? { mode: cmd.mode } : {}) }, {
      ...ports, beforeSend: (machine, mode) => ports.out(modeNotice(machine.name, mode)),
    })
    if (!result.ok) {
      ports.err(text[result.code])
      if (result.code === 'ambiguous') for (const m of result.machines ?? []) ports.err(`  ${cloudText(m.name, 80)} (${cloudText(m.id)})`)
      return 2
    }
    // Explicit terminal delivery is the only output of the link. Never send it to application logs.
    ports.out(modeNotice(result.machine.name, result.mode))
    ports.out(text.hint)
    ports.out(result.link)
    if (runOnHasDisplay(ports.loginEnv)) await ports.openBrowser(result.link).catch(() => false)
    return 0
  } catch {
    ports.err(text.failed)
    return 2
  }
}
