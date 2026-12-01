/**
 * install-doctor.ts — PURE: what `agentop doctor` says about THIS machine's installation, and which
 * of its findings `agentop doctor --fix` may repair.
 *
 * Born 2026-11-30: on the owner's Mac agentistics neither started nor updated, and the only way to
 * learn why was a list of commands read out over chat. The doctor asks those questions itself — the
 * binary on disk against the server answering, the service manager (launchd / systemd) and the file
 * it runs, who holds the ports and the data-dir lock, the store, the quarantine flag, duplicate
 * `agentop`s on the PATH, and the last lines of the service's error log — and says each answer in a
 * plain sentence, in English or Portuguese.
 *
 * Every repair here is one that cannot lose data: rewrite the service file to the current binary,
 * reload it, take back a provable stray server, remove a lock file nobody holds, clear the
 * quarantine flag, restart the service. NOTHING in this module, or the IO that performs it, deletes
 * the store. A finding with no safe repair carries no `fix` and is only reported.
 *
 * The facts are values (`DoctorFacts`), read by `install-doctor-io.ts`; every decision is here so
 * each check is tested on its own.
 */
/** The two languages the CLI speaks (mirrors `cli-lang.ts`, not imported: this module stays import-free). */
export type CliLang = 'en' | 'pt'

export type DoctorStatus = 'ok' | 'info' | 'warn' | 'problem'

/** The repairs `--fix` knows. Each is safe: none removes user data. */
export type FixId =
  | 'rewrite-unit'      // write the service file again for THIS binary, and reload it
  | 'reclaim-stray'     // stop a provable agentop server running outside the service, then start the service
  | 'start-service'     // start (or restart) the service so the current binary serves
  | 'remove-stale-lock' // delete the data-dir lock file when no live process holds it
  | 'clear-quarantine'  // macOS: `xattr -d com.apple.quarantine <binary>`

export interface DoctorCheck {
  id: string
  status: DoctorStatus
  title: string
  detail: string
  fix?: FixId
}

export type ServiceManagerKind = 'systemd' | 'launchd' | 'none'

export interface DoctorFacts {
  platform: string
  /** This binary's own version (`agentop --version`) and path. */
  binVersion: string
  binPath: string
  /** True when `binPath` is a compiled agentop (not `bun …/cli.ts` from a checkout). */
  compiled: boolean
  /** What answers `/api/version` on the api port, or null when nothing answers. */
  serverVersion: string | null
  port: number
  webPort: number
  manager: ServiceManagerKind
  /** The service file (unit / plist) exists. */
  unitInstalled: boolean
  /** The binary the service file runs (first word of ExecStart / the plist command), or null. */
  unitBinary: string | null
  unitBinaryExists: boolean
  /** macOS: the plist sets AGENTISTICS_LAUNCHD=1 (older plists did not). Null where it does not apply. */
  unitHasLaunchdMarker: boolean | null
  /** Is the service running, by the manager's own answer (null: the manager could not be asked). */
  unitRunning: boolean | null
  /** The pid the manager reports for the service (launchd pid / systemd MainPID), or null. */
  unitPid: number | null
  /** Who listens on each port, and whether it is an agentop process. */
  apiListener: { pid: number; agentop: boolean } | null
  webListener: { pid: number; agentop: boolean } | null
  /** The data-dir lock: its live holder (null = none), and whether the lock FILE is on disk. */
  lockHolder: number | null
  lockHolderAgentop: boolean
  /** The lock holder is the service's own process (or its child). */
  lockHolderIsUnit: boolean
  lockFilePresent: boolean
  /** The data dir: exists, readable and writable; preferences parse. */
  storePresent: boolean
  storeWritable: boolean
  preferencesOk: boolean
  /** macOS: the binary carries the quarantine flag (null: not macOS / could not be asked). */
  quarantined: boolean | null
  /** Every distinct `agentop` on the PATH, in PATH order (realpaths). */
  pathBinaries: string[]
  /** The last lines of the service's error log (may be empty). */
  errorLogTail: string[]
  errorLogPath: string | null
}

type T = { en: string; pt: string }
const say = (lang: CliLang, t: T) => (lang === 'pt' ? t.pt : t.en)

/** Pure: semver-ish compare, enough for x.y.z. Negative when a < b. */
export function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** Lines of a log tail that look like an error worth showing first. */
const ERRORISH = /error|fail|refus|exit|another agentop server|EADDRINUSE|killed|denied|not found/i

/**
 * PURE: every check, in reading order. Each is independent of the others' wording, so a test can
 * pin one without restating the rest.
 */
export function diagnose(f: DoctorFacts, lang: CliLang = 'en'): DoctorCheck[] {
  const out: DoctorCheck[] = []
  const add = (id: string, status: DoctorStatus, title: T, detail: T, fix?: FixId) =>
    out.push({ id, status, title: say(lang, title), detail: say(lang, detail), ...(fix ? { fix } : {}) })
  const managerName = lang === 'pt' ? 'de início automático' : 'automatic startup'

  // 1. Binary vs the server answering.
  if (f.serverVersion === null) {
    const fix: FixId | undefined = f.unitInstalled ? 'start-service' : undefined
    add('server-answering', 'problem',
      { en: 'No server answers', pt: 'Nenhum servidor responde' },
      {
        en: `Nothing answers on http://127.0.0.1:${f.port}/api/version.${f.unitInstalled ? ' --fix starts the service.' : ' Start it with `agentop` (Services → Start) or `agentop autostart server enable`.'}`,
        pt: `Nada responde em http://127.0.0.1:${f.port}/api/version.${f.unitInstalled ? ' O --fix inicia o serviço.' : ' Inicie pelo `agentop` (Serviços → Iniciar) ou `agentop autostart server enable`.'}`,
      }, fix)
  } else if (compareVersion(f.serverVersion, f.binVersion) < 0) {
    add('version-skew', 'problem',
      { en: 'The running server is older than the installed binary', pt: 'O servidor rodando é mais velho que o binário instalado' },
      {
        en: `Binary v${f.binVersion}, server v${f.serverVersion}: the update was installed but the server was not restarted onto it.`,
        pt: `Binário v${f.binVersion}, servidor v${f.serverVersion}: a atualização foi instalada mas o servidor não foi reiniciado nela.`,
      }, f.unitInstalled ? (f.lockHolder !== null && !f.lockHolderIsUnit && f.lockHolderAgentop ? 'reclaim-stray' : 'start-service') : undefined)
  } else if (compareVersion(f.serverVersion, f.binVersion) > 0) {
    add('version-skew', 'warn',
      { en: 'The running server is newer than this binary', pt: 'O servidor rodando é mais novo que este binário' },
      {
        en: `This binary is v${f.binVersion} (${f.binPath}) and the server reports v${f.serverVersion} — another agentop on the PATH is probably the one in use.`,
        pt: `Este programa é v${f.binVersion} (${f.binPath}) e o servidor diz v${f.serverVersion} — provavelmente outra cópia do agentop está em uso.`,
      })
  } else {
    add('server-answering', 'ok',
      { en: `Server v${f.serverVersion} answers`, pt: `Servidor v${f.serverVersion} responde` },
      { en: `Same version as this binary (${f.binPath}).`, pt: `Mesma versão deste binário (${f.binPath}).` })
  }

  // 2. The service manager and its file.
  if (f.manager === 'none') {
    add('service', 'info',
      { en: 'No service manager here', pt: 'Sem gerenciador de serviço aqui' },
      { en: `${f.platform}: the server runs only while started by hand.`, pt: `${f.platform}: o servidor só roda quando iniciado à mão.` })
  } else if (!f.unitInstalled) {
    add('service', 'info',
      { en: `Not installed as a ${managerName} service`, pt: `Não instalado como serviço ${managerName}` },
      { en: 'It will not start at login. `agentop autostart server enable` installs it.', pt: 'Não sobe sozinho no login. `agentop autostart server enable` instala.' })
  } else {
    const fixUnit: FixId | undefined = f.compiled ? 'rewrite-unit' : undefined
    if (f.unitBinary === null || !f.unitBinaryExists) {
      add('service-binary', 'problem',
        { en: 'The service points at a binary that does not exist', pt: 'O serviço aponta para um binário que não existe' },
        {
          en: `${managerName} runs ${f.unitBinary ?? '(unreadable)'}, which is not there. --fix rewrites it for ${f.binPath}.`,
          pt: `O ${managerName} roda ${f.unitBinary ?? '(ilegível)'}, que não existe. O --fix reescreve para ${f.binPath}.`,
        }, fixUnit)
    } else if (f.compiled && f.unitBinary !== f.binPath) {
      add('service-binary', 'warn',
        { en: 'The service runs a different agentop than this one', pt: 'O serviço roda um agentop diferente deste' },
        {
          en: `Service: ${f.unitBinary}; this: ${f.binPath}. --fix points the service at this one.`,
          pt: `Serviço: ${f.unitBinary}; este: ${f.binPath}. O --fix aponta o serviço para este.`,
        }, fixUnit)
    } else {
      add('service-binary', 'ok',
        { en: `${managerName} service installed`, pt: `Serviço ${managerName} instalado` },
        { en: `It runs ${f.unitBinary}.`, pt: `Roda ${f.unitBinary}.` })
    }
    if (f.unitHasLaunchdMarker === false) {
      add('service-marker', 'problem',
        { en: 'The startup configuration is from an older version', pt: 'A configuração de início automático é de uma versão antiga' },
        {
          en: 'The old startup configuration can prevent startup while another server is open. Run `agentop doctor --fix` to update it.',
          pt: 'A configuração antiga pode impedir o início quando outro servidor está aberto. Use `agentop doctor --fix` para atualizá-la.',
        }, fixUnit)
    }
    if (f.unitRunning === false) {
      add('service-running', f.serverVersion === null ? 'problem' : 'warn',
        { en: 'The service is not running', pt: 'O serviço não está rodando' },
        {
          en: f.serverVersion === null ? 'Nothing serves. --fix starts it.' : 'A server answers anyway — it runs OUTSIDE the service (see below).',
          pt: f.serverVersion === null ? 'Nada está servindo. O --fix inicia.' : 'Um servidor responde mesmo assim — ele roda FORA do serviço (veja abaixo).',
        }, f.serverVersion === null ? 'start-service' : undefined)
    } else if (f.unitRunning === null) {
      add('service-running', 'warn',
        { en: 'The service manager could not be asked', pt: 'Não foi possível consultar o gerenciador de serviço' },
        { en: `${managerName} did not answer.`, pt: `O ${managerName} não respondeu.` })
    }
  }

  // 3. Lock and stray servers.
  if (f.lockHolder !== null) {
    if (f.unitInstalled && !f.lockHolderIsUnit) {
      add('stray-server', f.lockHolderAgentop ? 'problem' : 'warn',
        { en: 'A server runs outside the service', pt: 'Um servidor roda fora do serviço' },
        f.lockHolderAgentop
          ? {
              en: `pid ${f.lockHolder} holds the data directory, so the service's own server cannot start and updates do not reach it. --fix stops it and starts the service.`,
              pt: `O pid ${f.lockHolder} segura a pasta de dados, então o servidor do serviço não sobe e as atualizações não chegam nele. O --fix o para e inicia o serviço.`,
            }
          : {
              en: `Cannot prove process ${f.lockHolder} is still holding this exact data folder's lock open, so nothing was stopped. Close the server from the terminal that started it, then run \`agentop doctor --fix\` again. To identify the program: \`ps -p ${f.lockHolder} -o command=\`.`,
              pt: `Não foi possível confirmar que o processo ${f.lockHolder} ainda mantém aberta a trava desta pasta de dados; nada foi parado. Feche o servidor pelo terminal onde o iniciou e execute \`agentop doctor --fix\` novamente. Para identificar o programa: \`ps -p ${f.lockHolder} -o command=\`.`,
            },
        f.lockHolderAgentop ? 'reclaim-stray' : undefined)
    } else {
      add('lock', 'ok',
        { en: 'Data directory lock', pt: 'Trava da pasta de dados' },
        { en: `Held by pid ${f.lockHolder}${f.lockHolderIsUnit ? ' (the service)' : ''}.`, pt: `Segura pelo pid ${f.lockHolder}${f.lockHolderIsUnit ? ' (o serviço)' : ''}.` })
    }
  } else if (f.lockFilePresent) {
    add('lock', 'warn',
      { en: 'A leftover lock file', pt: 'Arquivo de trava sobrando' },
      { en: 'The data-dir lock file is on disk but no process holds it. --fix removes the file (not the data).', pt: 'O arquivo de trava existe mas nenhum processo o segura. O --fix remove o arquivo (não os dados).' },
      'remove-stale-lock')
  }

  // 4. Ports.
  for (const [which, port, l] of [['api', f.port, f.apiListener], ['web', f.webPort, f.webListener]] as const) {
    if (l === null) continue
    if (!l.agentop) {
      add(`port-${which}`, 'problem',
        { en: `Port ${port} is taken by another program`, pt: `A porta ${port} está ocupada por outro programa` },
        { en: `pid ${l.pid} listens on ${port} and is not agentop; agentop cannot bind it. Close that program.`, pt: `O pid ${l.pid} escuta na ${port} e não é o agentop; o agentop não consegue usá-la. Feche esse programa.` })
    }
  }

  // 5. Store.
  if (!f.storePresent) {
    add('store', 'info',
      { en: 'No data directory yet', pt: 'Ainda sem pasta de dados' },
      { en: 'It is created on the first start.', pt: 'Ela é criada na primeira vez que o servidor sobe.' })
  } else if (!f.storeWritable) {
    add('store', 'problem',
      { en: 'The data directory cannot be written', pt: 'A pasta de dados não pode ser gravada' },
      { en: 'Check its owner and permissions; the doctor never changes them.', pt: 'Confira dono e permissões; o doctor nunca mexe nisso.' })
  } else if (!f.preferencesOk) {
    add('store', 'problem',
      { en: 'preferences.json does not parse', pt: 'O preferences.json está corrompido' },
      { en: 'The server refuses to guess over it. Fix or move the file by hand — the doctor never deletes it.', pt: 'O servidor não adivinha por cima dele. Conserte ou mova o arquivo à mão — o doctor nunca apaga.' })
  } else {
    add('store', 'ok', { en: 'Data directory readable and writable', pt: 'Pasta de dados legível e gravável' }, { en: '', pt: '' })
  }

  // 6. macOS quarantine.
  if (f.quarantined === true) {
    add('quarantine', 'problem',
      { en: 'macOS quarantine flag on the binary', pt: 'Marca de quarentena do macOS no binário' },
      { en: `macOS may refuse to run ${f.binPath}. --fix clears it (xattr -d com.apple.quarantine).`, pt: `O macOS pode se recusar a rodar ${f.binPath}. O --fix limpa (xattr -d com.apple.quarantine).` },
      'clear-quarantine')
  }

  // 7. PATH duplicates.
  if (f.pathBinaries.length > 1) {
    add('path', 'warn',
      { en: 'Several installed copies of agentop', pt: 'Várias cópias instaladas do agentop' },
      {
        en: `The first one wins: ${f.pathBinaries.join(', ')}. Remove the ones you do not use (the doctor does not).`,
        pt: `O primeiro vence: ${f.pathBinaries.join(', ')}. Remova os que você não usa (o doctor não remove).`,
      })
  }

  // 8. Error log tail — information, the reason for most of the above.
  if (f.errorLogTail.length > 0) {
    const tail = f.errorLogTail.filter(l => l.trim()).slice(-8)
    const errorish = tail.some(l => ERRORISH.test(l))
    add('error-log', errorish ? 'warn' : 'info',
      { en: `Last lines of the service log${f.errorLogPath ? ` (${f.errorLogPath})` : ''}`, pt: `Últimas linhas do log do serviço${f.errorLogPath ? ` (${f.errorLogPath})` : ''}` },
      { en: tail.join('\n'), pt: tail.join('\n') })
  }
  return out
}

/** Exit code: 0 healthy, 1 problems found (or left after --fix), 2 a repair failed. */
export function doctorExitCode(checks: readonly DoctorCheck[], fixes: readonly FixOutcome[] = []): 0 | 1 | 2 {
  if (fixes.some(x => !x.ok)) return 2
  return checks.some(c => c.status === 'problem') ? 1 : 0
}

export interface FixOutcome { fix: FixId; ok: boolean; message: string }

/**
 * PURE: the repairs to run, in a safe order, each once. A stray is stopped BEFORE the service is
 * (re)started, the service file is rewritten BEFORE it is started, and a lock file is removed only
 * when nothing holds it (the check that proposes it already established that).
 */
export function planFixes(checks: readonly DoctorCheck[]): FixId[] {
  const wanted = new Set(checks.map(c => c.fix).filter((x): x is FixId => !!x))
  const order: FixId[] = ['clear-quarantine', 'remove-stale-lock', 'rewrite-unit', 'reclaim-stray', 'start-service']
  const plan = order.filter(f => wanted.has(f))
  // Taking back a stray already ends with the service started; a second start is a second bounce.
  if (plan.includes('reclaim-stray')) return plan.filter(f => f !== 'start-service')
  return plan
}

const ICON: Record<DoctorStatus, string> = { ok: '✓', info: '·', warn: '!', problem: '✗' }

/** PURE: the text report. `color` off for a pipe. */
export function renderDoctor(checks: readonly DoctorCheck[], lang: CliLang, opts: { color?: boolean; fixes?: readonly FixOutcome[]; fixMode?: boolean } = {}): string {
  const c = opts.color ? { g: '\x1b[92m', r: '\x1b[91m', y: '\x1b[93m', d: '\x1b[2m', x: '\x1b[0m' } : { g: '', r: '', y: '', d: '', x: '' }
  const tint = (s: DoctorStatus) => (s === 'ok' ? c.g : s === 'problem' ? c.r : s === 'warn' ? c.y : c.d)
  const lines = [``, `  agentop doctor — ${lang === 'pt' ? 'instalação' : 'installation'}`, ``]
  for (const k of checks) {
    lines.push(`  ${tint(k.status)}${ICON[k.status]}${c.x} ${k.title}`)
    for (const l of k.detail.split('\n').filter(Boolean)) lines.push(`    ${c.d}${l}${c.x}`)
  }
  if (opts.fixes && opts.fixes.length > 0) {
    lines.push('', `  ${lang === 'pt' ? 'Reparos' : 'Repairs'}:`)
    const names: Record<FixId, string> = lang === 'pt'
      ? { 'clear-quarantine': 'Permitir abertura no macOS', 'remove-stale-lock': 'Liberar pasta de dados', 'rewrite-unit': 'Atualizar início automático', 'reclaim-stray': 'Reiniciar servidor', 'start-service': 'Iniciar servidor' }
      : { 'clear-quarantine': 'Allow opening on macOS', 'remove-stale-lock': 'Release data folder', 'rewrite-unit': 'Update automatic startup', 'reclaim-stray': 'Restart server', 'start-service': 'Start server' }
    for (const f of opts.fixes) lines.push(`  ${f.ok ? `${c.g}✓` : `${c.r}✗`}${c.x} ${names[f.fix]}: ${f.message}`)
  }
  const problems = checks.filter(k => k.status === 'problem').length
  const fixable = checks.filter(k => k.fix).length
  lines.push('')
  if (problems === 0) lines.push(`  ${c.g}${lang === 'pt' ? 'Tudo certo com a instalação.' : 'The installation looks healthy.'}${c.x}`)
  else if (!opts.fixMode && fixable > 0) lines.push(`  ${c.r}${problems} ${lang === 'pt' ? 'problema(s).' : 'problem(s).'}${c.x} ${lang === 'pt' ? '`agentop doctor --fix` repara o que é seguro (nunca apaga seus dados).' : '`agentop doctor --fix` repairs what is safe (never deletes your data).'}`)
  else lines.push(`  ${c.r}${problems} ${lang === 'pt' ? 'problema(s) sem reparo automático.' : 'problem(s) with no automatic repair.'}${c.x}`)
  lines.push('')
  return lines.join('\n')
}
