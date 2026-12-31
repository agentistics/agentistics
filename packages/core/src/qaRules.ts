/**
 * qaRules.ts — PURE. The QA, model-routing and hand-off rules every user's leaders and reviewers follow,
 * the ONE source for the managed skills, the spawn context and the installed briefing.
 *
 * Harness-neutral on purpose: no vendor or model is named, only tiers ("top", "mid", "light") and
 * "a different model/provider", so the same text is right for any harness. No double quotes and no
 * newlines: it travels through TOML/JSON-escaped argv. Every rule has a Portuguese twin with the
 * same meaning, rendered when the briefing or UI language is Portuguese.
 */

/** How a QA round runs: one pass, same reviewer, resume the author, cap at three rejections, one slice. */
export const QA_LOOP_RULE = 'QA is ONE pass: all findings at once, each P1/P2/P3, ending with nothing more to report. Re-QA: the SAME reviewer model, only the previous list plus regressions. A fix resumes the AUTHOR session while alive. 3rd rejection: the leader stops, cuts the piece smaller or changes the plan, and records why. One slice per piece.'
export const QA_LOOP_RULE_PT = 'A QA é UMA passada: todos os achados de uma vez, cada um P1/P2/P3, terminando com nada mais a apontar. Re-QA: o MESMO modelo revisor, só a lista anterior mais regressões. Um ajuste retoma a sessão do AUTOR enquanto estiver viva. 3ª rejeição: o líder para, recorta a peça ou muda o plano e registra o porquê. Uma fatia por peça.'

/** Who reviews: risk decides the tier. */
export const QA_ROUTING_RULE = 'Route QA by risk: default to a light-tier model or another provider, never the author model; the top tier only for security or architecture.'
export const QA_ROUTING_RULE_PT = 'Roteie a QA por risco: por padrão um modelo de camada leve ou outro provedor, nunca o modelo do autor; a camada de topo só para segurança ou arquitetura.'

/** Who writes: the top tier is for the hard part only. */
export const AUTHOR_TIER_RULE = 'Author on the top tier only for design and hard bugs; scoped implementation on the mid tier.'
export const AUTHOR_TIER_RULE_PT = 'Autor na camada de topo só em desenho e bug difícil; implementação delimitada na camada intermediária.'

/** When a leader hands over, and where big reads go. */
export const LEADER_HANDOFF_RULE = 'Hand off at ~60% of your context window or at the hand-off threshold set in Settings, whichever comes first, never near the limit; send big reads (logs, diffs, the whole board) to a file plus grep or a cheap worker.'
export const LEADER_HANDOFF_RULE_PT_FULL = 'Faça o hand-off com ~60% da janela de contexto ou no limite de hand-off definido em Ajustes, o que vier primeiro, nunca perto do limite; leituras grandes (logs, diffs, o quadro inteiro) vão para arquivo + grep ou um worker barato.'

/** The general briefing's own wording (everyone reads it, so it names the leader instead of addressing one). */
export const LEADER_HANDOFF_BRIEF = 'A leader hands off at ~60% of its context window or at the hand-off threshold set in Settings, whichever comes first; big reads go to a file plus grep or a cheap worker.'

/** Portuguese twin of the briefing's hand-off line. */
export const LEADER_HANDOFF_RULE_PT = 'O líder faz o hand-off com ~60% da janela de contexto ou no limite dos Ajustes, o que vier primeiro; leituras grandes vão para arquivo + grep ou um worker barato.'
