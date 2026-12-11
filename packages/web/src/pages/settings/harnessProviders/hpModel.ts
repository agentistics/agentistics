/**
 * hpModel.ts — PURE: the wire shapes of `/api/harness-providers/*` (a mirror of engine-api 1.33's `Hp*` types; the
 * web bundle does not depend on engine-api), the screen's words in pt/en, and the small decisions the screen makes
 * (order, filters, which pill a test state wears, what a connection's subtitle says). No IO, no React.
 *
 * The catalogue is the harness's OWN (OpenCode ~320 providers, Hermes ~80) and is never filtered here except by what
 * the person types or the chip they pick: "popular" is only an ORDER.
 */

import { HARNESS_LABELS } from '@agentistics/core'

export type HpHarness = 'opencode' | 'hermes'
export const HP_HARNESSES: readonly HpHarness[] = ['opencode', 'hermes']
export type Lang = 'pt' | 'en'
export type HpSentence = Record<'en' | 'pt', string>

export interface HpWhen { key: string; op: 'eq' | 'neq'; value: string }
export interface HpField { key: string; kind: 'text' | 'select'; label: string; secret: boolean; env?: string; placeholder?: string; optional?: boolean; options?: { label: string; value: string; hint?: string }[]; when?: HpWhen }
export interface HpMethod { id: string; type: 'api' | 'oauth' | 'env'; label: string; fields: HpField[]; unsupported?: HpSentence }
export interface HpModelSummary { id: string; name: string; context?: number; output?: number; reasoning?: boolean; costIn?: number; costOut?: number; status?: string }
export interface HpCatalogProvider {
  id: string; name: string; harness: HpHarness; sharedId: string | null; env: string[]; baseUrl?: string; family: string
  methods: HpMethod[]; modelCount: number; models: HpModelSummary[]; popular: number | null; connected: boolean; logo?: string
}
export interface HpCatalog { harness: HpHarness; source: string; version?: string; generatedAt: string; providers: HpCatalogProvider[]; sentence?: HpSentence }
export type HpTestState = 'ok' | 'refused' | 'no-model-access' | 'unknown' | 'untested'
export interface HpTestResult { state: HpTestState; at: string; harness?: HpHarness; latencyMs?: number; models?: number; credit?: string; usedMessage?: boolean; sentence: HpSentence }
export type HpStorage = 'sealed' | 'harness-file' | 'harness-env' | 'oauth' | 'process-env'
export interface HpConnection {
  id: string; name: string; harnessIds: Partial<Record<HpHarness, string>>; useIn: Partial<Record<HpHarness, boolean>>
  storage: HpStorage; terminal: Partial<Record<HpHarness, boolean>>; methodId: string
  fields: { key: string; set: boolean; last4?: string }[]; custom?: { baseUrl: string }
  models: Partial<Record<HpHarness, { enabled: string[] | null; default: string | null }>>
  lastTest: HpTestResult | null; protectable: boolean
}
export interface HpOauthFlow { flowId: string; url: string; mode: 'auto' | 'code'; instructions: string; expiresAt: string }
export type HpAnswer<T> = { ok: true; value: T } | { ok: false; code: string; sentence?: HpSentence }

export const sentenceOf = (s: HpSentence | undefined, lang: Lang, fallback: string): string => (s ? s[lang] || s.en : '') || fallback

/** The harness's display name, read from the catalog (`HARNESS_LABELS`). */
export const harnessName = (h: HpHarness): string => HARNESS_LABELS[h]

// ── order and filters ──────────────────────────────────────────────────────────────────────────

/** PURE. Popular first (their own order), then every other provider A–Z. Nothing is dropped. */
export function orderCatalog(providers: readonly HpCatalogProvider[]): { popular: HpCatalogProvider[]; rest: HpCatalogProvider[] } {
  const popular = providers.filter(p => p.popular !== null).sort((a, b) => (a.popular ?? 0) - (b.popular ?? 0))
  const rest = providers.filter(p => p.popular === null).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
  return { popular, rest }
}

export type PickerChip = 'all' | 'oauth'
export const isOauth = (p: Pick<HpCatalogProvider, 'methods'>) => p.methods.some(m => m.type === 'oauth' && !m.unsupported)

/** PURE. The providers matching the typed text (name or id, accents ignored) and the chosen chip. */
export function filterCatalog(providers: readonly HpCatalogProvider[], query: string, chip: PickerChip): HpCatalogProvider[] {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const q = fold(query.trim())
  return providers.filter(p => (chip === 'oauth' ? isOauth(p) : true) && (!q || fold(`${p.name} ${p.id}`).includes(q)))
}

// ── words ──────────────────────────────────────────────────────────────────────────────────────

export function kindOf(p: Pick<HpCatalogProvider, 'methods'>, pt: boolean): string {
  const usable = p.methods.filter(m => !m.unsupported)
  const oauth = usable.some(m => m.type === 'oauth'), api = usable.some(m => m.type === 'api')
  if (oauth && api) return pt ? 'Login com conta ou chave' : 'Sign in or key'
  if (oauth) return pt ? 'Login com conta' : 'Sign in with account'
  const first = usable[0]
  if (first?.type === 'env') return pt ? `${first.fields.length} campo${first.fields.length > 1 ? 's' : ''}` : `${first.fields.length} field${first.fields.length > 1 ? 's' : ''}`
  const extra = (first?.fields ?? []).filter(f => !f.secret).length
  if (extra) return pt ? `Chave + ${extra} campo${extra > 1 ? 's' : ''}` : `Key + ${extra} field${extra > 1 ? 's' : ''}`
  if (!first && p.methods.length) return pt ? 'Ainda não disponível' : 'Not available yet'
  return pt ? 'Chave de API' : 'API key'
}

export const fmtCount = (n: number, pt: boolean) => n.toLocaleString(pt ? 'pt-BR' : 'en-US')

export function modelsLabel(n: number, pt: boolean): string {
  return pt ? `${fmtCount(n, pt)} modelo${n === 1 ? '' : 's'}` : `${fmtCount(n, pt)} model${n === 1 ? '' : 's'}`
}

/** The tone and word a test state wears. "Cannot tell" (network) is never painted as a wrong key. */
export function testPill(t: HpTestResult | null, storage: HpStorage, pt: boolean): { tone: 'ok' | 'warn' | 'error' | 'muted'; text: string } {
  if (!t || t.state === 'untested') return { tone: 'muted', text: pt ? 'Não testado' : 'Not tested' }
  if (t.state === 'ok') return { tone: 'ok', text: pt ? 'Funcionando' : 'Working' }
  if (t.state === 'refused') return storage === 'oauth' ? { tone: 'warn', text: pt ? 'Renovar login' : 'Sign in again' } : { tone: 'error', text: pt ? 'Chave recusada' : 'Key refused' }
  if (t.state === 'no-model-access') return { tone: 'warn', text: pt ? 'Sem acesso ao modelo' : 'No model access' }
  return { tone: 'warn', text: pt ? 'Não deu para testar' : 'Could not test' }
}

/** PURE. "Chave de API · 20 modelos" / "Personalizado · llm.empresa.com" / "Login com conta · só OpenCode". */
export function connectionMeta(c: HpConnection, modelCount: number | null, pt: boolean): string {
  const parts: string[] = []
  if (c.custom) {
    let host = c.custom.baseUrl
    try { host = new URL(c.custom.baseUrl).host } catch { /* keep the text */ }
    parts.push(pt ? 'Personalizado' : 'Custom', host)
  } else {
    parts.push(storageWord(c.storage, pt))
    if (c.lastTest?.credit) parts.push(pt ? `crédito ${c.lastTest.credit}` : `credit ${c.lastTest.credit}`)
    else if (modelCount !== null && modelCount > 0) parts.push(modelsLabel(modelCount, pt))
  }
  const used = HP_HARNESSES.filter(h => c.useIn[h])
  if (used.length === 1 && !c.custom) parts.push(pt ? `só ${harnessName(used[0]!)}` : `${harnessName(used[0]!)} only`)
  return parts.join(' · ')
}

export function storageWord(s: HpStorage, pt: boolean): string {
  switch (s) {
    case 'sealed': return pt ? 'Chave de API' : 'API key'
    case 'oauth': return pt ? 'Login com conta' : 'Signed in with account'
    case 'harness-file': return pt ? 'Salva pelo OpenCode, em texto no disco' : 'Saved by OpenCode, in plain text'
    case 'harness-env': return pt ? 'Salva pelo Hermes, em texto no disco' : 'Saved by Hermes, in plain text'
    case 'process-env': return pt ? 'Variável do ambiente' : 'Environment variable'
  }
}

/** "Chave no cofre · termina em a91f". */
export function accessLine(c: HpConnection, pt: boolean): string {
  const last4 = c.fields.find(f => f.last4)?.last4
  if (c.storage === 'sealed') return last4 ? (pt ? `Chave no cofre · termina em ${last4}` : `Key in the vault · ends in ${last4}`) : (pt ? 'No cofre' : 'In the vault')
  if (c.storage === 'oauth') return pt ? 'Login com conta · o assistente renova sozinho' : 'Signed in · the assistant renews it'
  return storageWord(c.storage, pt)
}

/** "há 2 min", "agora", "há 3 h", "ontem". */
export function ago(iso: string, now: number, pt: boolean): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return pt ? 'agora' : 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return pt ? `há ${m} min` : `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return pt ? `há ${h} h` : `${h} h ago`
  const d = Math.round(h / 24)
  return pt ? `há ${d} dia${d > 1 ? 's' : ''}` : `${d} day${d > 1 ? 's' : ''} ago`
}

/** PURE. The default model of a harness across connections: the first connection that names one. */
export function harnessDefault(conns: readonly HpConnection[], h: HpHarness): { conn: HpConnection; model: string } | null {
  for (const c of conns) { const d = c.models[h]?.default; if (c.useIn[h] && d) return { conn: c, model: d } }
  return null
}

/** PURE. A model row's subtitle: "200k contexto · US$ 3/15 por 1M · raciocínio". */
export function modelMeta(m: HpModelSummary, pt: boolean): string {
  const out: string[] = []
  if (m.context) out.push(pt ? `${fmtCount(Math.round(m.context / 1000), pt)}k contexto` : `${fmtCount(Math.round(m.context / 1000), pt)}k context`)
  if (m.costIn != null && m.costOut != null) out.push(pt ? `US$ ${m.costIn}/${m.costOut} por 1M` : `$${m.costIn}/${m.costOut} per 1M`)
  if (m.reasoning) out.push(pt ? 'raciocínio' : 'reasoning')
  return out.join(' · ')
}

/** Monogram letters for a provider with no logo. */
export function monogramOf(name: string): string {
  return (name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || '?').toUpperCase()
}

export function hueOf(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

/**
 * Where a person creates a key, for the providers people use most. A link, not a list of providers: a provider not
 * named here simply shows the instruction without a button.
 */
export const KEY_PAGES: Record<string, string> = {
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  google: 'https://aistudio.google.com/apikey',
  'opencode-go': 'https://opencode.ai/auth',
  opencode: 'https://opencode.ai/auth',
  deepseek: 'https://platform.deepseek.com/api_keys',
  xai: 'https://console.x.ai',
  groq: 'https://console.groq.com/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  'together': 'https://api.together.ai/settings/api-keys',
  fireworks: 'https://fireworks.ai/account/api-keys',
  cerebras: 'https://cloud.cerebras.ai',
  moonshotai: 'https://platform.moonshot.ai/console/api-keys',
  zhipuai: 'https://open.bigmodel.cn/usercenter/apikeys',
  huggingface: 'https://huggingface.co/settings/tokens',
  nvidia: 'https://build.nvidia.com',
  perplexity: 'https://www.perplexity.ai/account/api/keys',
}

/** PURE. Which visible fields still need a value (opencode's `when` conditions honoured). */
export function fieldVisible(f: Pick<HpField, 'when'>, values: Readonly<Record<string, string>>): boolean {
  if (!f.when) return true
  const v = values[f.when.key] ?? ''
  return f.when.op === 'eq' ? v === f.when.value : v !== f.when.value
}
export function missingFields(fields: readonly HpField[], values: Readonly<Record<string, string>>): string[] {
  return fields.filter(f => !f.optional && fieldVisible(f, values) && !(values[f.key] ?? '').trim()).map(f => f.key)
}

/** PURE. The words of the screen. */
export function HP_COPY(pt: boolean) {
  return pt ? {
    section: 'Provedores de modelo · uma chave serve a todos os assistentes',
    connect: 'Conectar provedor', none: 'Nenhum provedor conectado ainda. Conecte um para o OpenCode e o Hermes usarem.',
    defaults: 'Padrão de cada assistente', change: 'Trocar', noDefault: 'Nenhum escolhido — o assistente usa o dele',
    access: 'Acesso', defaultModel: 'Modelo padrão', lastTest: 'Último teste', terminal: 'Terminal',
    changeKey: 'Trocar chave', chooseModels: (n: number | null, m: number | null) => n === null || m === null ? 'Escolher modelos' : `Escolher modelos (${n} de ${m})`,
    testNow: 'Testar agora', testing: 'Testando…', useOutside: 'Usar também fora do agentistics', protect: 'Proteger', remove: 'Remover conexão',
    removeTitle: (n: string) => `Remover ${n}?`, removeNote: 'Apaga a chave salva no cofre e as cópias que estiverem nos arquivos do OpenCode e do Hermes, inclusive as usadas no terminal. Para voltar, conecte de novo.', removeConfirm: 'Remover',
    expand: (n: string) => `Abrir ${n}`, collapse: (n: string) => `Fechar ${n}`,
    close: 'Fechar', cancel: 'Cancelar', back: 'Voltar', continue: 'Continuar', finish: 'Concluir', save: 'Salvar',
    steps: ['Provedor', 'Acesso', 'Modelos', 'Teste'], customSteps: ['Endereço', 'Modelos', 'Teste'], testAndSave: 'Testar e salvar',
    search: (n: number) => `Buscar entre ${fmtCount(n, true)} provedores`, all: 'Todos', oauthChip: 'Login com conta', customChip: 'Personalizado',
    popular: 'Populares', az: 'Todos · A–Z', results: (n: number, q: string) => `${n} resultado${n === 1 ? '' : 's'} para “${q}”`,
    custom: 'Provedor personalizado', customNote: 'LiteLLM, vLLM, Ollama, proxy da empresa — qualquer URL compatível com OpenAI',
    loadingCatalog: 'Lendo a lista de provedores do assistente…', catalogFailed: 'Não deu para ler a lista de provedores. Tente de novo.',
    title: (n: string) => `Conectar ${n}`, swap: 'Trocar',
    keyStep1: 'Crie uma chave no site', keyStep1Note: (n: string) => `Abre o painel de chaves de ${n} em outra aba.`, keyStep1NoLink: (n: string) => `Entre no site de ${n} e crie uma chave de API.`,
    openSite: (n: string) => `Abrir o site de ${n}`, keyStep2: 'Cole a chave', keyPlaceholder: 'Cole a chave aqui',
    secure: 'A chave fica criptografada no cofre do agentistics e só é entregue ao assistente quando ele abre uma sessão. Ela não aparece de novo nesta tela.',
    terminalCopy: (h: string) => `Usar também quando eu abrir o ${h} no terminal`, terminalWarn: 'Opcional e desligado por padrão: grava a chave no arquivo do próprio assistente, sem criptografia.',
    methodPick: 'Escolha como entrar', oauthStep1: 'Entre com a sua conta', oauthStep1Note: 'Abre a página de login em outra aba. Se ela mostrar um código, cole abaixo.',
    oauthOpen: (n: string) => `Entrar com ${n}`, oauthGo: (n: string) => `Abrir o login de ${n}`, oauthCode: 'Código mostrado após o login (se houver)', oauthWaiting: 'Esperando o login… a tela continua sozinha quando o login termina.',
    oauthNote: 'O login fica guardado pelo próprio assistente, que o renova sozinho.',
    unsupported: 'Este jeito de entrar ainda não dá para fazer pela tela.',
    modelsTitle: 'Quais modelos aparecem para escolher nas sessões', modelsTotal: (n: number) => `${fmtCount(n, true)} no total`, searchModel: 'Buscar modelo',
    modelsHint: 'Marque os que quer ver. O padrão é o que a sessão nova usa se você não escolher. Nenhum marcado = todos aparecem.',
    makeDefault: 'Tornar padrão', isDefault: 'Padrão', noModels: 'Este provedor não informou modelos; o assistente mostra os dele.',
    useIn: 'Usar em', notKnown: (h: string) => `O ${h} não conhece este provedor`, notInstalled: (h: string) => `O ${h} não está instalado nesta máquina`, sameKey: (h: string) => `Mesmo provedor no ${h} — sem colar a chave de novo`,
    keyEnds: (l: string) => `Chave terminando em ${l}`,
    addTo: (h: string, n: string) => `Usar ${n} também no ${h}, com a mesma chave`, oauthOnly: (h: string) => `Login com conta fica só no OpenCode; para o ${h}, conecte com uma chave`,
    protectFirst: (h: string) => `Proteja a chave primeiro para usá-la no ${h}`, added: (h: string, n: string) => `${n} agora também é usado pelo ${h}, com a mesma chave.`,
    oauthStays: 'Login com conta fica só no OpenCode',
    testingTitle: 'Testando a conexão', testingNote: 'Pedindo a lista de modelos ao provedor — não gasta créditos.',
    okTitle: 'Funcionando', okNote: (n: string, ms: number | undefined, m: number | undefined) => `${n} respondeu${ms != null ? ` em ${ms} ms` : ''}${m != null ? ` · ${m} modelos disponíveis para esta chave` : ''}.`,
    badTitle: 'Chave recusada', badNote: 'O provedor respondeu “não autorizado”. Confira se copiou a chave inteira ou gere outra no site.',
    netTitle: 'Não deu para testar agora', netNote: 'Sem resposta do provedor (rede ou serviço fora do ar). A chave foi guardada; testamos de novo sozinhos.',
    noAccessTitle: 'Sem acesso a este modelo', untestedTitle: 'Sem teste automático', untestedNote: 'Este provedor não tem uma lista de modelos para testar sem gastar. Teste com uma mensagem curta, se quiser.',
    testWithMessage: 'Testar com 1 mensagem curta', otherKey: 'Colar outra chave', testAgain: 'Testar de novo', finishAnyway: 'Concluir assim mesmo', testContinue: 'Testar e continuar',
    name: 'Nome', namePh: 'ex.: LiteLLM da empresa', url: 'Endereço (URL base)', urlHint: 'Qualquer serviço compatível com a API da OpenAI: LiteLLM, vLLM, Ollama, LM Studio, OpenRouter próprio.',
    customKey: 'Chave (se o serviço pedir)', found: (n: number) => `✓ ${n} encontrado${n === 1 ? '' : 's'} no endereço`, addModel: 'Adicionar um modelo pelo nome', add: 'Adicionar',
    discover: 'Procurar modelos', badUrl: 'O endereço precisa começar com http:// ou https://.',
    defaultTitle: (h: string) => `Modelo padrão do ${h}`, knows: (h: string, n: number) => `${h} conhece ${fmtCount(n, true)} provedores. Os que você já conectou aparecem prontos.`,
    searchHarness: (h: string, n: number) => `Buscar entre ${fmtCount(n, true)} provedores do ${h}`, connected: 'Já conectados', others: 'Outros', ready: 'Pronto',
    vaultShared: (h: string) => `Chave do cofre · usada também pelo ${h}`, vaultOnly: 'Chave do cofre',
    defaultFor: (h: string) => `Modelo padrão do ${h}`, defaultHint: (h: string) => `Vale para as próximas sessões do ${h}. Sem abrir o terminal e sem “${h.toLowerCase()} setup”.`,
    pickDefault: 'Escolha um modelo', noneConnected: 'Conecte um provedor primeiro.',
    failed: 'Não deu certo. Tente de novo.', missing: 'Preencha os campos marcados.', protectNote: 'Guardamos no cofre, testamos e só então tiramos do arquivo.',
    degraded: 'Lista do assistente indisponível agora — mostrando a última conhecida.',
  } : {
    section: 'Model providers · one key serves every assistant',
    connect: 'Connect provider', none: 'No provider connected yet. Connect one for OpenCode and Hermes to use.',
    defaults: 'Each assistant’s default', change: 'Change', noDefault: 'None chosen — the assistant uses its own',
    access: 'Access', defaultModel: 'Default model', lastTest: 'Last test', terminal: 'Terminal',
    changeKey: 'Change key', chooseModels: (n: number | null, m: number | null) => n === null || m === null ? 'Choose models' : `Choose models (${n} of ${m})`,
    testNow: 'Test now', testing: 'Testing…', useOutside: 'Also use outside agentistics', protect: 'Protect', remove: 'Remove connection',
    removeTitle: (n: string) => `Remove ${n}?`, removeNote: 'Deletes the saved key from the vault and any copies in OpenCode and Hermes files, including those used in the terminal. To come back, connect again.', removeConfirm: 'Remove',
    expand: (n: string) => `Open ${n}`, collapse: (n: string) => `Close ${n}`,
    close: 'Close', cancel: 'Cancel', back: 'Back', continue: 'Continue', finish: 'Done', save: 'Save',
    steps: ['Provider', 'Access', 'Models', 'Test'], customSteps: ['Address', 'Models', 'Test'], testAndSave: 'Test and save',
    search: (n: number) => `Search ${fmtCount(n, false)} providers`, all: 'All', oauthChip: 'Sign in with account', customChip: 'Custom',
    popular: 'Popular', az: 'All · A–Z', results: (n: number, q: string) => `${n} result${n === 1 ? '' : 's'} for “${q}”`,
    custom: 'Custom provider', customNote: 'LiteLLM, vLLM, Ollama, a company proxy — any OpenAI-compatible URL',
    loadingCatalog: 'Reading the assistant’s provider list…', catalogFailed: 'Could not read the provider list. Try again.',
    title: (n: string) => `Connect ${n}`, swap: 'Change',
    keyStep1: 'Create a key on the website', keyStep1Note: (n: string) => `Opens ${n}’s key page in another tab.`, keyStep1NoLink: (n: string) => `Go to ${n}’s website and create an API key.`,
    openSite: (n: string) => `Open ${n}’s website`, keyStep2: 'Paste the key', keyPlaceholder: 'Paste the key here',
    secure: 'The key is encrypted in agentistics’ vault and handed to the assistant only when it opens a session. It is not shown on this screen again.',
    terminalCopy: (h: string) => `Also use it when I open ${h} in the terminal`, terminalWarn: 'Optional and off by default: writes the key to the assistant’s own file, unencrypted.',
    methodPick: 'Choose how to sign in', oauthStep1: 'Sign in with your account', oauthStep1Note: 'Opens the sign-in page in another tab. If it shows a code, paste it below.',
    oauthOpen: (n: string) => `Sign in with ${n}`, oauthGo: (n: string) => `Open the ${n} sign-in page`, oauthCode: 'Code shown after signing in (if any)', oauthWaiting: 'Waiting for the sign-in… the screen moves on by itself when it finishes.',
    oauthNote: 'The sign-in is kept by the assistant itself, which renews it.',
    unsupported: 'This way of signing in cannot be done from the screen yet.',
    modelsTitle: 'Which models appear to choose in sessions', modelsTotal: (n: number) => `${fmtCount(n, false)} in total`, searchModel: 'Search model',
    modelsHint: 'Tick the ones you want to see. The default is what a new session uses if you do not pick. None ticked = all appear.',
    makeDefault: 'Make default', isDefault: 'Default', noModels: 'This provider stated no models; the assistant shows its own.',
    useIn: 'Use in', notKnown: (h: string) => `${h} does not know this provider`, notInstalled: (h: string) => `${h} is not installed on this machine`, sameKey: (h: string) => `Same provider in ${h} — no need to paste the key again`,
    keyEnds: (l: string) => `Key ending in ${l}`,
    addTo: (h: string, n: string) => `Use ${n} in ${h} too, with the same key`, oauthOnly: (h: string) => `Account sign-in stays in OpenCode; for ${h}, connect with a key`,
    protectFirst: (h: string) => `Protect the key first to use it in ${h}`, added: (h: string, n: string) => `${n} is now also used by ${h}, with the same key.`,
    oauthStays: 'Account sign-in stays in OpenCode',
    testingTitle: 'Testing the connection', testingNote: 'Asking the provider for its model list — costs no credits.',
    okTitle: 'Working', okNote: (n: string, ms: number | undefined, m: number | undefined) => `${n} answered${ms != null ? ` in ${ms} ms` : ''}${m != null ? ` · ${m} models available for this key` : ''}.`,
    badTitle: 'Key refused', badNote: 'The provider answered “unauthorized”. Check that you copied the whole key, or create another on the website.',
    netTitle: 'Could not test right now', netNote: 'No answer from the provider (network or service down). The key was saved; we will test again by ourselves.',
    noAccessTitle: 'No access to this model', untestedTitle: 'No automatic test', untestedNote: 'This provider has no model list to test for free. Test with one short message, if you like.',
    testWithMessage: 'Test with 1 short message', otherKey: 'Paste another key', testAgain: 'Test again', finishAnyway: 'Finish anyway', testContinue: 'Test and continue',
    name: 'Name', namePh: 'e.g. Company LiteLLM', url: 'Address (base URL)', urlHint: 'Any service compatible with the OpenAI API: LiteLLM, vLLM, Ollama, LM Studio, your own OpenRouter.',
    customKey: 'Key (if the service asks)', found: (n: number) => `✓ ${n} found at the address`, addModel: 'Add a model by name', add: 'Add',
    discover: 'Find models', badUrl: 'The address must start with http:// or https://.',
    defaultTitle: (h: string) => `${h} default model`, knows: (h: string, n: number) => `${h} knows ${fmtCount(n, false)} providers. The ones you already connected appear ready.`,
    searchHarness: (h: string, n: number) => `Search ${fmtCount(n, false)} ${h} providers`, connected: 'Already connected', others: 'Others', ready: 'Ready',
    vaultShared: (h: string) => `Vault key · also used by ${h}`, vaultOnly: 'Vault key',
    defaultFor: (h: string) => `${h} default model`, defaultHint: (h: string) => `Applies to the next ${h} sessions. No terminal, no “${h.toLowerCase()} setup”.`,
    pickDefault: 'Choose a model', noneConnected: 'Connect a provider first.',
    failed: 'That did not work. Try again.', missing: 'Fill in the marked fields.', protectNote: 'We save it in the vault, test it, and only then take it out of the file.',
    degraded: 'The assistant’s list is unavailable now — showing the last one known.',
  }
}
export type HpCopy = ReturnType<typeof HP_COPY>
