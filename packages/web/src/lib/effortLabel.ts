/**
 * effortLabel.ts — PURE: an effort level in plain words, PT and EN.
 *
 * The levels are the harness's own closed set (`effortScale.ts`) and are sent to the CLI untouched;
 * this only changes what a person READS. A level nobody has named here is shown as the CLI spells it,
 * never hidden or guessed.
 */
type Lang = 'pt' | 'en'

const WORDS: Record<string, { pt: string; en: string }> = {
  minimal: { pt: 'Mínimo', en: 'Minimal' },
  low: { pt: 'Baixo', en: 'Low' },
  medium: { pt: 'Médio', en: 'Medium' },
  standard: { pt: 'Padrão', en: 'Standard' },
  high: { pt: 'Alto', en: 'High' },
  xhigh: { pt: 'Muito alto', en: 'Very high' },
  max: { pt: 'Máximo', en: 'Max' },
  maximum: { pt: 'Máximo', en: 'Maximum' },
  ultra: { pt: 'Ultra', en: 'Ultra' },
}

export function effortLabel(value: string, lang: Lang): string {
  return WORDS[value.toLowerCase()]?.[lang] ?? value
}
