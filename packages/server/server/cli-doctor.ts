/**
 * cli-doctor.ts — `agentop doctor [--exposed]`.
 *
 * Prints the go-live checklist and exits non-zero on any failure, so exposing an instance can
 * be gated on a single command instead of on remembering nine environment variables.
 * `--exposed` evaluates against the strict (public) bar even when the profile is not yet set,
 * which is how you check readiness BEFORE flipping it.
 *
 * It evaluates this process's environment. The source is always printed, so the verdict is never
 * about an ambiguous machine.
 */
import { existsSync, readFileSync } from 'node:fs'
import { capabilitiesFor, resolveProfile } from './exposure'
import { resolveRuntime } from './runtime-profile'
import { runPreflight, allPassed } from './preflight'
import { readNativeBind } from './native-bind'
import { PORT, WEB_PORT } from './config'

const GREEN = '\x1b[92m'
const RED = '\x1b[91m'
const YELLOW = '\x1b[93m'
const DIM = '\x1b[2m'
const RESET = '\x1b[0m'

/**
 * `agentop doctor [--fix] [--json] [--exposed]`.
 *
 * Without `--exposed`: the INSTALLATION doctor (`install-doctor.ts`) — binary vs running server, the
 * service (launchd/systemd) and the binary it runs, ports, lock, stray servers, store, quarantine,
 * PATH duplicates, the service's error log — then the exposure checklist as before. `--fix` repairs
 * the safe findings (never deletes data). Exit 0 healthy, 1 problems found, 2 a repair failed.
 * `--exposed` keeps its old meaning exactly: the go-live checklist against the public bar, alone.
 */
export const DOCTOR_HELP = `
  agentop doctor [--fix] [--json] [--lang en|pt]
  agentop doctor --exposed

  Explains why agentistics cannot start or update and how to fix the installation.

  --fix      safely repair the installation and try starting again. Never deletes
             your data. If a program cannot be identified safely, leave it running
             and explain how to close it from the terminal that started it.
  --json     the installation report as JSON
  --exposed  only the exposure preflight, against the strict public bar

  Exit: 0 healthy · 1 problems found · 2 a repair failed
`

export async function runDoctorCommand(argv: string[]): Promise<never> {
  const { resolveLang } = await import('./cli-lang')
  const lang = argv.includes('--lang') ? (argv[argv.indexOf('--lang') + 1] === 'pt' ? 'pt' : 'en') : await resolveLang()
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(doctorHelp(lang) + '\n'); process.exit(0) }
  if (argv.includes('--exposed')) process.exit((await runDoctor(true, true)) ? 0 : 1)

  const fix = argv.includes('--fix')
  const asJson = argv.includes('--json')
  const { diagnose, doctorExitCode, planFixes, renderDoctor } = await import('./install-doctor')
  const { gatherDoctorFacts, runDoctorFixes } = await import('./install-doctor-io')
  const deps = await realDoctorDeps()
  let checks = diagnose(await gatherDoctorFacts(deps), lang)
  let fixes: import('./install-doctor').FixOutcome[] = []
  if (fix) {
    const facts = await gatherDoctorFacts(deps)
    fixes = await runDoctorFixes(planFixes(diagnose(facts, lang)), facts, deps)
    if (fixes.length > 0) checks = diagnose(await gatherDoctorFacts(deps), lang)
  }
  const code = doctorExitCode(checks, fixes)
  if (asJson) {
    process.stdout.write(JSON.stringify({ ok: code === 0, exitCode: code, checks, fixes }, null, 2) + '\n')
    process.exit(code)
  }
  process.stdout.write(renderDoctor(checks, lang, { color: process.stdout.isTTY === true, fixes, fixMode: fix }))
  const exposureOk = await runDoctor(false, false)
  process.exit(code !== 0 ? code : exposureOk ? 0 : 1)
}

export function doctorHelp(lang: 'en' | 'pt'): string {
  return lang === 'pt' ? `
  agentop doctor [--fix] [--json] [--lang en|pt]
  agentop doctor --exposed

  Confere por que o agentistics não inicia ou não atualiza e explica como resolver.
  --fix      repara o que é seguro e tenta iniciar de novo. Nunca apaga seus dados.
             Se não puder identificar um programa com segurança, deixa-o aberto
             e explica como fechá-lo pelo terminal onde você o iniciou.
  --json     mostra o diagnóstico em formato JSON
  --exposed  confere somente se o acesso público está configurado

  Resultado: 0 tudo certo · 1 problemas encontrados · 2 reparo falhou
` : DOCTOR_HELP
}

/**
 * The real machine's `DoctorDeps`, built ONLY from helpers that already exist — no new raw writer
 * (`delivery/doors.lint.test.ts`): processes through `runAsync`, the lock through
 * `probeInstanceLock`/`claimInstanceLock` (claim + release removes a lock nobody holds, atomically),
 * the service file through `enableAutostart`. Tests never build this.
 */
async function realDoctorDeps(): Promise<import('./install-doctor-io').DoctorDeps> {
  const { accessSync, constants, realpathSync, statSync } = await import('node:fs')
  const { serverLockFile } = await import('./config')
  const { dirname } = await import('node:path')
  const { CURRENT_VERSION } = await import('./version')
  const { launchdAgentOf, unitPath, enableAutostart, restartAutostart } = await import('./autostart')
  const { probeInstanceLock, claimInstanceLock, readHolderCommand, isAgentopServerCommand } = await import('./single-instance')
  const { reclaimStrayServer, startServerUnit } = await import('./server-ownership-io')
  const { runAsync } = await import('./macos-processes-io')
  const { signalIdentity } = await import('./single-instance')
  const agent = launchdAgentOf('server')
  const uid = String(process.getuid?.() ?? '')
  const run = async (argv: string[]) => {
    const r = await runAsync(argv, 8_000)
    return { code: r.ok ? 0 : 1, stdout: r.stdout, stderr: '' }
  }
  const instanceLockPath = serverLockFile()
  return {
    platform: process.platform,
    execPath: process.execPath,
    binVersion: CURRENT_VERSION,
    port: PORT,
    webPort: WEB_PORT,
    // The lock lives at the root of the data dir; naming the dir through it keeps this module off the
    // pinned list of book references (delivery/doors.lint).
    dataDir: dirname(instanceLockPath),
    instanceLockPath,
    uid,
    pathEnv: process.env.PATH ?? '',
    plistPath: agent.plist,
    launchdLabel: agent.label,
    launchdErrLog: agent.errFile,
    unitPath: unitPath('server'),
    run,
    serverVersion: async port => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(2_000) })
        if (!r.ok) return null
        const v = (await r.json() as { current?: unknown }).current
        return typeof v === 'string' && v ? v : null
      } catch { return null }
    },
    lockHolder: file => probeInstanceLock(file),
    isAgentopPid: async pid => { const c = readHolderCommand(pid); return c !== undefined && isAgentopServerCommand(c) },
    isAgentopLockHolder: async pid => process.platform === 'darwin' ? signalIdentity(pid, instanceLockPath) !== null : (() => { const c = readHolderCommand(pid); return c !== undefined && isAgentopServerCommand(c) })(),
    parentOf: async pid => {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
        return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || null
      } catch {
        return Number((await run(['ps', '-o', 'ppid=', '-p', String(pid)])).stdout.trim()) || null
      }
    },
    cgroupOf: pid => { try { return readFileSync(`/proc/${pid}/cgroup`, 'utf8') } catch { return '' } },
    exists: existsSync,
    readText: p => { try { return statSync(p).isFile() ? readFileSync(p, 'utf8') : null } catch { return null } },
    writable: p => { try { accessSync(p, constants.R_OK | constants.W_OK); return true } catch { return false } },
    realpath: realpathSync,
    repairs: {
      removeStaleLock: async () => {
        const claim = await claimInstanceLock(instanceLockPath)
        if (!claim.ok) return { ok: false, message: `the lock is held${claim.holder ? ` by pid ${claim.holder}` : ''} — left alone` }
        await claim.release()
        return { ok: true, message: `removed ${instanceLockPath}` }
      },
      rewriteUnit: async () => {
        // macOS: the LOADED copy is the old plist — unload it (harmless when not loaded) so the
        // rewritten one is what launchd reads. `enableAutostart` writes it and loads it.
        if (process.platform === 'darwin') await run(['launchctl', 'bootout', `gui/${uid}/${agent.label}`])
        const r = await enableAutostart('server')
        return { ok: r.ok, message: r.message.split('\n')[0] ?? '' }
      },
      reclaimStray: async () => {
        const r = await reclaimStrayServer()
        if (r.kind === 'failed') return { ok: false, message: `pid ${r.pid} did not stop: ${r.reason}` }
        if (r.kind === 'unproven') return { ok: false, message: `Cannot safely identify process ${r.pid}. Close the server from the terminal that started it, then run agentop doctor --fix. Nothing was stopped.` }
        const s = await startServerUnit()
        return { ok: s.ok, message: (r.kind === 'reclaimed' ? `stopped pid ${r.pid}; ` : '') + s.message }
      },
      startService: async running => {
        if (running) {
          const r = await restartAutostart('server')
          return { ok: r.ok, message: r.message.split('\n')[0] ?? '' }
        }
        const s = await startServerUnit()
        return { ok: s.ok, message: s.message }
      },
    },
  }
}

/** The go-live checklist (the original `agentop doctor`). Returns whether every check passed. */
async function runDoctor(exposed: boolean, verdictLine: boolean): Promise<boolean> {

  // WSL: a missing/stale logon entry means the distro (and agentop) is down until a terminal opens.
  try {
    const { repairWslAutostart } = await import('./autostart')
    const line = await repairWslAutostart({ enableIfMissing: false })
    if (line) process.stdout.write(`  ${line}\n`)
  } catch { /* best-effort: the doctor's own checks must still run */ }

  const envVars = process.env as Record<string, string | undefined>
  const allowedOrigins = (envVars.AGENTISTICS_ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const tls = envVars.AGENTISTICS_TLS === '1'
  const trustProxy = envVars.AGENTISTICS_TRUST_PROXY === '1'

  // Derive the profile and capabilities from this process's environment.
  const env = {
    exposure: envVars.AGENTISTICS_EXPOSURE,
    allowLocalShell: envVars.AGENTISTICS_ALLOW_LOCAL_SHELL === '1',
    tls,
    runtime: resolveRuntime(envVars).profile,
  }
  const profile = resolveProfile(env)
  const caps = capabilitiesFor(profile, env)

  // What THIS process's own server actually listens on: `index.ts` binds `0.0.0.0` unconditionally
  // today (security finding S-1; see native-bind.ts's header).
  const nativeBindResult = readNativeBind([PORT, WEB_PORT])

  const checks = runPreflight({
    profile: exposed ? 'public' : profile,
    caps,
    tls,
    trustProxy,
    allowedOrigins,
    nativeBind: { ports: [PORT, WEB_PORT], result: nativeBindResult },
  })

  const readFrom = 'this process environment'
  console.log(`\n  agentistics — exposure preflight ${DIM}(profile: ${exposed ? 'public (forced)' : profile})${RESET}`)
  console.log(`  ${DIM}config read from: ${readFrom}${RESET}\n`)

  for (const c of checks) {
    const icon = c.status === 'pass' ? `${GREEN}✓${RESET}` : c.status === 'warn' ? `${YELLOW}!${RESET}` : `${RED}✗${RESET}`
    console.log(`  ${icon} ${c.label}`)
    console.log(`    ${DIM}${c.detail}${RESET}`)
  }

  // The environment sessions start in (login-env.ts): counts and names only, never values.
  {
    const { resolveLoginEnv } = await import('./sessions/login-env')
    const r = await resolveLoginEnv()
    const icon = r.source === 'login' ? `${GREEN}✓${RESET}` : `${YELLOW}!${RESET}`
    const segs = (r.env?.PATH ?? '').split(':').filter(Boolean).length
    const vars = Object.keys(r.env ?? {}).filter(k => k !== 'PATH').join(', ') || 'none'
    console.log(`\n  ${icon} Session environment (${r.source})`)
    console.log(`    ${DIM}login-shell PATH: ${segs} entries; toolchain vars: ${vars}${RESET}`)
  }

  // The service (Linux, solo/member machines): is the server that holds the data dir the one the
  // unit started? Informational — it does not decide the exposure verdict below.
  if (process.platform === 'linux') {
    const { serviceFindings, parseIsActive } = await import('./server-restart-plan')
    const { unitPath } = await import('./autostart')
    const { probeInstanceLock } = await import('./single-instance')
    const { serverLockFile } = await import('./config')
    const unitFile = unitPath('server')
    const unitText = existsSync(unitFile) ? readFileSync(unitFile, 'utf8') : null
    if (unitText !== null) {
      const pid = await probeInstanceLock(serverLockFile())
      let cgroup = ''
      if (pid !== null) { try { cgroup = readFileSync(`/proc/${pid}/cgroup`, 'utf8') } catch { /* gone */ } }
      let unitActive: boolean | null = null
      try {
        const p = Bun.spawnSync(['systemctl', '--user', 'is-active', 'agentop-server'], { stderr: 'ignore' })
        unitActive = parseIsActive(p.stdout.toString())
      } catch { /* no systemctl */ }
      for (const f of serviceFindings({ unitText, unitActive, holder: pid === null ? null : { pid, cgroup } })) {
        const icon = f.status === 'pass' ? `${GREEN}✓${RESET}` : `${YELLOW}!${RESET}`
        console.log(`\n  ${icon} ${f.label}`)
        console.log(`    ${DIM}${f.detail}${RESET}`)
      }
    }
  }

  const ok = allPassed(checks)
  if (verdictLine || !ok) {
    console.log(
      ok
        ? `\n  ${GREEN}Ready to expose.${RESET}\n`
        : `\n  ${RED}NOT ready${RESET} — fix every ✗ above before opening the tunnel.\n`,
    )
  } else console.log('')
  return ok
}
