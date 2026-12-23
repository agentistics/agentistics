/**
 * The MCP analytics tools' LEGACY arithmetic — over `/api/data` (`AppData`), moved verbatim out of the
 * tool switch so the projected path (`projected-analytics.ts`) can be checked against exactly what the
 * surface emits (`surface-parity.ts`). Pure: data in, the tool's JSON value out.
 */
import { calcStreak, canonicalProjectPath, costState, tokenImpact, IMPACT_SOURCES } from "@agentistics/core";
import { filterSessions, sessionHarness, sessionMessages, sessionTokens, statsCacheTotals, type AnySession } from "./session-tokens.js";

export function legacySummary(data: any, harness?: string): unknown {
  const unified = !harness || harness === "all";
  const sc = data.statsCache ?? {};
  // statsCache is Claude-only; its modelUsage is the whole-history fallback (see statsCacheTotals).
  const totals = statsCacheTotals(sc);

  // Aggregate from sessions (the only harness-aware source). statsCache is
  // Claude-only, so it's used as a fallback ONLY for the unified/claude view.
  const allSessions = filterSessions((data.sessions ?? []) as AnySession[], harness);
  let totalCostUSD = 0;
  let totalUnpriced = 0;
  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0;
  const modelTokens: Record<string, number> = {};
  const projectSessions: Record<string, number> = {};
  const activeDates = new Set<string>();
  const localDates = new Set<string>();
  for (const s of allSessions) {
    const { input, output, cacheRead, cacheWrite, cost, unpriced, tokensUnavailable } = sessionTokens(s);
    totalUnpriced += unpriced;
    if (!tokensUnavailable) {
      totalInput += input; totalOutput += output; totalCacheRead += cacheRead; totalCacheWrite += cacheWrite;
      totalCostUSD += cost;
      if (s.model) modelTokens[s.model] = (modelTokens[s.model] ?? 0) + input + output;
    }
    if (s.project_path) {
      const root = canonicalProjectPath(s.project_path);
      projectSessions[root] = (projectSessions[root] ?? 0) + 1;
    }
    if (s.start_time) {
      activeDates.add(String(s.start_time).slice(0, 10));
      // The streak counts LOCAL days, like the screens' (`localActivityDates`).
      const d = new Date(s.start_time);
      if (!Number.isNaN(d.getTime())) localDates.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
  }
  // Hidden session rows are absent from lists and rankings, but their real spend stays in totals.
  if (unified) for (const s of data.historicalUsage ?? []) {
    const t = sessionTokens(s);
    totalUnpriced += t.unpriced;
    if (!t.tokensUnavailable) {
      totalInput += t.input; totalOutput += t.output; totalCacheRead += t.cacheRead; totalCacheWrite += t.cacheWrite;
      totalCostUSD += t.cost;
    }
  }
  const grandTokens = totalInput + totalOutput + totalCacheRead + totalCacheWrite;
  const allUnpriced = totalUnpriced > 0 && totalUnpriced >= grandTokens && totalCostUSD === 0 && !(unified || harness === "claude" ? totals.cost : 0);
  const claudeFallback = unified || harness === "claude";
  const topModel =
    Object.entries(modelTokens).sort(([, a], [, b]) => b - a)[0]?.[0]
    ?? (claudeFallback ? totals.topModel ?? "—" : "—");
  const topProject = Object.entries(projectSessions).sort(([, a], [, b]) => b - a)[0]?.[0] ?? "—";

  return {
    harness: unified ? "all" : harness,
    totalInputTokens:      totalInput    || (claudeFallback ? totals.input : 0),
    totalOutputTokens:     totalOutput   || (claudeFallback ? totals.output : 0),
    totalCacheReadTokens:  totalCacheRead  || (claudeFallback ? totals.cacheRead : 0),
    totalCacheWriteTokens: totalCacheWrite || (claudeFallback ? totals.cacheWrite : 0),
    // Every token unpriced (and no Claude cache total to fall back on) is "not recorded", never a 0.
    estimatedCostUSD:      allUnpriced ? null : Math.round((totalCostUSD || (claudeFallback ? totals.cost : 0)) * 100) / 100,
    // PRICE.UNKNOWN: tokens of models with no price are counted above but not priced; the cost is a floor.
    ...(totalUnpriced > 0 ? { unpricedTokens: totalUnpriced, costNote: "estimatedCostUSD excludes usage of models with no price (+ unpriced usage)" } : {}),
    // Playful equivalents of the four-counter total (same factors as the Home card; rough, for fun).
    playfulImpact: (() => {
      const i = tokenImpact({
        input: totalInput || (claudeFallback ? totals.input : 0),
        output: totalOutput || (claudeFallback ? totals.output : 0),
        cacheRead: totalCacheRead || (claudeFallback ? totals.cacheRead : 0),
        cacheWrite: totalCacheWrite || (claudeFallback ? totals.cacheWrite : 0),
      })
      return { litresOfWater: Math.round(i.litres * 100) / 100, trees: Math.round(i.trees * 1000) / 1000, kWh: Math.round(i.kwh * 100) / 100,
        note: "Just for fun: a very rough estimate, not a measurement. Cache reads count 10%.", sources: IMPACT_SOURCES }
    })(),
    totalSessions: allSessions.length,
    topModel,
    topProject,
    activeDays: activeDates.size || (claudeFallback ? sc.activeDays ?? 0 : 0),
    // Claude's comes from its statsCache; any other single harness has no cache, so its streak is read
    // off its own sessions (null only when it has none to read).
    // The unified view reads every harness's sessions (local days, like the Home) and merges Claude's cache.
    currentStreak: unified
      ? Math.max(localDates.size > 0 ? calcStreak(localDates) : 0, sc.currentStreak ?? 0)
      : harness === "claude" ? sc.currentStreak ?? 0 : localDates.size > 0 ? calcStreak(localDates) : null,
  };
}

export function legacyHarnesses(data: any): unknown {
  const present = (data.harnesses ?? ["claude"]) as string[];
  const sessions = (data.sessions ?? []) as AnySession[];
  const rows = present.map((h) => {
    const hs = sessions.filter((s) => sessionHarness(s) === h);
    let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0, unpricedSum = 0, messages = 0, lastActive = "";
    for (const s of hs) {
      const t = sessionTokens(s);
      unpricedSum += t.unpriced;
      if (!t.tokensUnavailable) {
        input += t.input; output += t.output; cacheRead += t.cacheRead; cacheWrite += t.cacheWrite; cost += t.cost;
      }
      messages += sessionMessages(s);
      if (s.start_time && String(s.start_time) > lastActive) lastActive = String(s.start_time);
    }
    return {
      harness: h,
      sessions: hs.length,
      messages,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
      estimatedCostUSD: costState(unpricedSum, input + output + cacheRead + cacheWrite) === "unknown" ? null : Math.round(cost * 100) / 100,
      ...(unpricedSum > 0 ? { unpricedTokens: unpricedSum } : {}),
      lastActive: lastActive || null,
    };
  }).sort((a, b) => b.totalTokens - a.totalTokens);
  return rows;
}

/** Hidden historical usage a view may count: only the all-harness one (it belongs to no listed harness). */
function anonymousUsage(data: any, harness?: string): AnySession[] {
  return !harness || harness === "all" ? (data.historicalUsage ?? []) as AnySession[] : [];
}

function addAmounts(agg: { inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costUSD: number; unpriced: number }, s: AnySession): void {
  const t = sessionTokens(s);
  agg.unpriced += t.unpriced;
  if (t.tokensUnavailable) return;
  agg.inputTokens += t.input; agg.outputTokens += t.output; agg.cacheRead += t.cacheRead; agg.cacheWrite += t.cacheWrite;
  agg.costUSD += t.cost;
}

export function legacyProjects(data: any, harness?: string): unknown {
  // projects[] only has {name, path, sessions:[{sessionId}]} — aggregate tokens/cost from sessions
  const allSessions = filterSessions((data.sessions ?? []) as AnySession[], harness);
  const byPath: Record<string, { sessions: number; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costUSD: number; unpriced: number; messages: number; lastActive: string; languages: string[] }> = {};
  for (const s of allSessions) {
    // The project ROOT: a worktree's sessions roll up to its repository (A4.4 decision 2).
    const key = canonicalProjectPath(s.project_path as string);
    if (!key) continue;
    if (!byPath[key]) byPath[key] = { sessions: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUSD: 0, unpriced: 0, messages: 0, lastActive: "", languages: [] };
    const agg = byPath[key]!;
    const { input, output, cacheRead, cacheWrite, cost, unpriced, tokensUnavailable } = sessionTokens(s);
    agg.sessions     += 1;
    agg.unpriced     += unpriced;
    if (!tokensUnavailable) {
      agg.inputTokens  += input;
      agg.outputTokens += output;
      agg.cacheRead    += cacheRead;
      agg.cacheWrite   += cacheWrite;
      agg.costUSD      += cost;
    }
    agg.messages     += sessionMessages(s);
    if (!agg.lastActive || (s.start_time ?? "") > agg.lastActive) agg.lastActive = s.start_time ?? "";
    for (const lang of s.languages ?? []) if (!agg.languages.includes(lang)) agg.languages.push(lang);
  }
  // The hidden historical spend happened in these projects: amounts only, never a session.
  for (const s of anonymousUsage(data, harness)) {
    const key = canonicalProjectPath(s.project_path as string);
    if (!key) continue;
    addAmounts(byPath[key] ??= { sessions: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUSD: 0, unpriced: 0, messages: 0, lastActive: "", languages: [] }, s);
  }
  // `data.projects` lists every worktree as its own entry: fold them into their root, counting their
  // sessions together, and name the row after the root's own entry when there is one.
  type Root = { name: string; path: string; sessions: unknown[] };
  const roots = new Map<string, Root>();
  for (const p of (data.projects ?? []) as Array<any>) {
    const path = canonicalProjectPath(p.path ?? "");
    const r: Root = roots.get(path) ?? { name: p.name, path, sessions: [] };
    if (p.path === path) r.name = p.name;
    r.sessions.push(...(p.sessions ?? []));
    roots.set(path, r);
  }
  const projects = [...roots.values()];
  const summary = projects
    // When scoped to a harness, drop projects with no sessions in that harness.
    .filter((p: any) => !harness || harness === "all" || byPath[p.path])
    .map((p: any) => {
      const agg = byPath[p.path] ?? { sessions: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUSD: 0, unpriced: 0, messages: 0, lastActive: "", languages: [] };
      return {
        name: p.name,
        path: p.path,
        sessions: (!harness || harness === "all") ? (p.sessions ?? []).length : agg.sessions,
        messages: agg.messages,
        inputTokens: agg.inputTokens,
        outputTokens: agg.outputTokens,
        totalTokens: agg.inputTokens + agg.outputTokens,
        estimatedCostUSD: costState(agg.unpriced, agg.inputTokens + agg.outputTokens + agg.cacheRead + agg.cacheWrite) === "unknown" ? null : Math.round(agg.costUSD * 10000) / 10000,
        ...(agg.unpriced > 0 ? { unpricedTokens: agg.unpriced } : {}),
        lastActive: agg.lastActive || null,
        languages: agg.languages,
      };
    })
    .sort((a: any, b: any) => b.totalTokens - a.totalTokens);
  return summary;
}

export function legacyCosts(data: any, harness?: string): unknown {
  // The unified/claude view uses statsCache.modelUsage (Claude-complete, incl.
  // meta-only sessions). A specific harness is aggregated per-model from its
  // sessions, since statsCache is Claude-only.
  if (harness === "claude" || ((!harness || harness === "all") && !(data.sessions?.length || data.historicalUsage?.length))) {
    const usage = (data.statsCache?.modelUsage ?? {}) as Record<string, any>;
    const breakdown = Object.entries(usage)
      .map(([model, u]: [string, any]) => ({
        model,
        inputTokens: u.inputTokens ?? 0,
        outputTokens: u.outputTokens ?? 0,
        cacheReadTokens: u.cacheReadTokens ?? 0,
        cacheWriteTokens: u.cacheWriteTokens ?? 0,
        totalTokens: u.totalTokens ?? 0,
        estimatedCostUSD: u.costUSD ?? 0,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);
    return breakdown;
  }
  const byModel: Record<string, { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; estimatedCostUSD: number }> = {};
  const unified = !harness || harness === 'all';
  const cached = unified ? Object.entries(data.statsCache?.modelUsage ?? {}) : [];
  for (const [model, u] of cached as [string, any][]) byModel[model] = {
    inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0,
    cacheReadTokens: u.cacheReadTokens ?? u.cacheReadInputTokens ?? 0,
    cacheWriteTokens: u.cacheWriteTokens ?? u.cacheCreationInputTokens ?? 0,
    estimatedCostUSD: statsCacheTotals({ modelUsage: { [model]: u } }).cost,
  };
  const visible = filterSessions((data.sessions ?? []) as AnySession[], harness)
    .filter(s => !cached.length || sessionHarness(s) !== 'claude');
  for (const s of [...visible, ...(unified ? data.historicalUsage ?? [] : [])]) {
    const model = (s.model as string) || "unknown";
    if (!byModel[model]) byModel[model] = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUSD: 0 };
    const agg = byModel[model]!;
    const { input, output, cacheRead, cacheWrite, cost, tokensUnavailable } = sessionTokens(s);
    if (!tokensUnavailable) {
      agg.inputTokens += input; agg.outputTokens += output; agg.cacheReadTokens += cacheRead; agg.cacheWriteTokens += cacheWrite;
      agg.estimatedCostUSD += cost;
    }
  }
  const breakdown = Object.entries(byModel)
    .map(([model, u]) => ({
      model,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cacheReadTokens: u.cacheReadTokens,
      cacheWriteTokens: u.cacheWriteTokens,
      totalTokens: u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens,
      estimatedCostUSD: Math.round(u.estimatedCostUSD * 10000) / 10000,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  return breakdown;
}

export function legacyRepos(data: any, harness?: string): unknown {
  const allSessions = filterSessions((data.sessions ?? []) as AnySession[], harness);
  const byRemote: Record<string, { sessions: number; messages: number; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costUSD: number; unpriced: number; lastActive: string }> = {};
  for (const s of allSessions) {
    const key = (s.git_remote as string) || "";
    if (!byRemote[key]) byRemote[key] = { sessions: 0, messages: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUSD: 0, unpriced: 0, lastActive: "" };
    const agg = byRemote[key]!;
    const { input, output, cacheRead, cacheWrite, cost, unpriced, tokensUnavailable } = sessionTokens(s);
    agg.sessions += 1;
    agg.unpriced += unpriced;
    agg.messages += sessionMessages(s);
    if (!tokensUnavailable) {
      agg.inputTokens += input; agg.outputTokens += output; agg.cacheRead += cacheRead; agg.cacheWrite += cacheWrite;
      agg.costUSD += cost;
    }
    if (s.start_time && String(s.start_time) > agg.lastActive) agg.lastActive = String(s.start_time);
  }
  for (const s of anonymousUsage(data, harness)) {
    addAmounts(byRemote[(s.git_remote as string) || ""] ??= { sessions: 0, messages: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUSD: 0, unpriced: 0, lastActive: "" }, s);
  }
  const rows = Object.entries(byRemote)
    .map(([remote, agg]) => ({
      repo: remote || "unlinked",
      remote: remote || null,
      sessions: agg.sessions,
      messages: agg.messages,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      totalTokens: agg.inputTokens + agg.outputTokens + agg.cacheRead + agg.cacheWrite,
      estimatedCostUSD: costState(agg.unpriced, agg.inputTokens + agg.outputTokens + agg.cacheRead + agg.cacheWrite) === "unknown" ? null : Math.round(agg.costUSD * 10000) / 10000,
      ...(agg.unpriced > 0 ? { unpricedTokens: agg.unpriced } : {}),
      lastActive: agg.lastActive || null,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  return rows;
}
