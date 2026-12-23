/**
 * PLAYFUL equivalents for a token total: litres of water, trees, kWh. A joke with arithmetic, not
 * a measurement — the card that shows it says so in its "i".
 *
 * Every factor comes from ONE published estimate, cited next to it. They are rough, they describe
 * a typical chat query (not any particular model, data centre or cache-heavy agent loop), and the
 * three results are linked: energy is the base, water and CO2 are per-kWh ratios of the same paper.
 *
 *  - ENERGY  0,3 Wh per ChatGPT (GPT-4o) query of ~500 output tokens  =>  0,6 Wh per 1k tokens.
 *    Epoch AI, "How much energy does ChatGPT use?" (You, J., Feb 2025).
 *  - WATER and CO2: Google, "Measuring the environmental impact of delivering AI at Google Scale"
 *    (Aug 2025): median Gemini text prompt = 0,24 Wh, 0,26 mL of water, 0,03 gCO2e (market-based).
 *    Kept as ratios per kWh: 0,26 mL / 0,24 Wh = ~1,083 L/kWh; 0,03 g / 0,24 Wh = 0,125 kg/kWh.
 *  - WEIGHTS the energy factor is per GENERATED query, but cache reads are most of an agent's volume
 *    and cost far less compute: they count at 10% (the same ratio as their price discount); input,
 *    output and cache writes count in full.
 *  - TREES   a mature tree absorbs about 48 lb = ~21,8 kg of CO2 per year (Arbor Day Foundation,
 *    from US Department of Energy figures).
 */
import type { Lang } from './types'
import type { TokenBreakdown } from './tokens'

export const IMPACT_SOURCES = {
  energy: 'Epoch AI, "How much energy does ChatGPT use?" (2025): 0.3 Wh per ~500-token query',
  waterCo2: 'Google, "Measuring the environmental impact of delivering AI at Google Scale" (2025): 0.24 Wh, 0.26 mL water, 0.03 gCO2e per median prompt',
  tree: 'Arbor Day Foundation: a mature tree absorbs ~48 lb (21.8 kg) of CO2 per year',
} as const

export const KWH_PER_1K_TOKENS = 0.0006
export const LITRES_PER_KWH = 0.26 / 1000 / 0.24 * 1000 // 0,26 mL per 0,24 Wh = L per kWh
export const KG_CO2_PER_KWH = 0.03 / 0.24 // g per Wh = kg per kWh
export const KG_CO2_PER_TREE_YEAR = 21.77

/** How much of a counter's tokens count toward energy: cache reads are cheap compute (price ratio ~10x). */
export const CACHE_READ_WEIGHT = 0.1

/** Tokens that count toward the energy estimate: input + output + cache write in full, cache read at 10%. */
export function impactTokens(t: TokenBreakdown): number {
  const f = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0)
  return f(t.input) + f(t.output) + f(t.cacheWrite) + f(t.cacheRead) * CACHE_READ_WEIGHT
}

export interface TokenImpact {
  litres: number
  trees: number
  kwh: number
}

/** The three playful equivalents of a token breakdown (a non-finite or negative counter reads as none). */
export function tokenImpact(tokens: TokenBreakdown): TokenImpact {
  const t = impactTokens(tokens)
  const kwh = (t / 1000) * KWH_PER_1K_TOKENS
  return {
    kwh,
    litres: kwh * LITRES_PER_KWH,
    trees: (kwh * KG_CO2_PER_KWH) / KG_CO2_PER_TREE_YEAR,
  }
}

/** "≈ 1,2 mil" (pt) / "≈ 1.2k" (en); small numbers keep up to 2 significant decimals. */
export function fmtImpact(v: number, lang: Lang): string {
  const loc = lang === 'pt' ? 'pt-BR' : 'en-US'
  const nf = (n: number, d: number) => new Intl.NumberFormat(loc, { maximumFractionDigits: d }).format(n)
  const sfx = lang === 'pt'
    ? [[1e9, ' bi'], [1e6, ' mi'], [1e3, ' mil']] as const
    : [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']] as const
  for (const [base, s] of sfx) if (v >= base) return `${nf(v / base, 1)}${s}`
  if (v >= 100) return nf(Math.round(v), 0)
  if (v >= 10) return nf(v, 1)
  if (v >= 0.01) return nf(v, 2)
  return v > 0 ? (lang === 'pt' ? '< 0,01' : '< 0.01') : '0'
}

/** "≈ 3" for a value, but never "≈ < 0,01": a bound is not an approximation. */
function approx(formatted: string): string {
  return formatted.startsWith('<') ? formatted : `≈ ${formatted}`
}

/** The three display strings, e.g. `["≈ 1,2 mil L", "≈ 0,3 árvore…"]`. */
export function tokenImpactLabels(tokens: TokenBreakdown, lang: Lang): { water: string; trees: string; energy: string } {
  const i = tokenImpact(tokens)
  const pt = lang === 'pt'
  const treeWord = i.trees === 1 ? (pt ? 'árvore' : 'tree') : (pt ? 'árvores' : 'trees')
  return {
    water: `${approx(fmtImpact(i.litres, lang))} L`,
    trees: `${approx(fmtImpact(i.trees, lang))} ${treeWord}`,
    energy: `${approx(fmtImpact(i.kwh, lang))} kWh`,
  }
}

/** The "i" text: how the numbers are computed, and that it is a rough, playful approximation. */
export function tokenImpactExplained(lang: Lang): string {
  return lang === 'pt'
    ? 'Só como brincadeira: uma estimativa bem aproximada, não uma medição. Energia: 0,6 Wh a cada 1.000 tokens (Epoch AI, 2025: ~0,3 Wh por consulta de ~500 tokens). '
      + 'Água: ~1,08 L por kWh e CO₂: ~0,125 kg por kWh (Google, 2025: 0,24 Wh, 0,26 mL de água e 0,03 g de CO₂ por prompt). '
      + 'Árvores: CO₂ que uma árvore madura absorve em 1 ano, ~21,8 kg (Arbor Day Foundation). '
      + 'Leituras de cache contam 10%, porque custam muito menos processamento. '
      + 'Vale para uma consulta de chat típica; seu modelo, data center e uso de cache real podem diferir bastante.'
    : 'Just for fun: a very rough estimate, not a measurement. Energy: 0.6 Wh per 1,000 tokens (Epoch AI, 2025: ~0.3 Wh per ~500-token query). '
      + 'Water: ~1.08 L per kWh and CO₂: ~0.125 kg per kWh (Google, 2025: 0.24 Wh, 0.26 mL of water and 0.03 g CO₂ per prompt). '
      + 'Trees: the CO₂ a mature tree absorbs in one year, ~21.8 kg (Arbor Day Foundation). '
      + 'Cache reads count 10%, because they take much less processing. '
      + 'It assumes a typical chat query; your model, data centre and real cache use can differ a lot.'
}
