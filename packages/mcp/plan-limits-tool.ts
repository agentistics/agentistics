import { freeSlotTotals, routeRecommendation, unmeasuredFreeSlots, type HarnessId, type RouteKind } from "@agentistics/core";

/** A label is a display name, never an address: nothing with an `@` reaches an agent. */
const plainLabel = (v: unknown): string | undefined => typeof v === "string" ? v.replace(/@/g, "") : undefined;

/** The `agentistics_plan_limits` handler, split out so it can be exercised without the stdio server. */
export function planLimitsTool(
  args: { kind?: RouteKind; authorHarness?: string } | undefined,
  /** The `GET /api/plan-limits` body (fetched by the caller so the policy lint sees the route). */
  body: { harnesses?: Record<string, { spawnable: boolean; unavailableReason?: string }>; budgets?: any[]; unmeasured?: { harness: string; account: string; status: 'hold'; reason: string }[]; freeSlots?: number; freeSlotsMeasured?: boolean; freeSlotsByHarness?: Record<string, number>; freeSlotsByAccount?: Record<string, number>; liveSessions?: any[]; pauseUntil?: number; now?: number; hiddenFromAgents?: any[] },
) {
  // Only the agent-visible rows reach this point; `limits`, owner labels and `hiddenFromAgents` stay behind.
  const budgets = (body.budgets ?? []).map(b => {
    const { accountLabel, ...rest } = b;
    const label = plainLabel(accountLabel);
    return label !== undefined ? { ...rest, accountLabel: label } : rest;
  });
  // FLUXO.AVISOS 6: the routing answer names a provider it could not judge (stale or never read) only if the body lists it as startable.
  const visibleHarnesses = Object.entries(body.harnesses ?? {}).filter(([, v]) => v?.spawnable).map(([h]) => h) as HarnessId[];
  const routed = args?.kind ? routeRecommendation(budgets, args.kind, args.authorHarness, { visibleHarnesses }) : undefined;
  const recommendation = routed?.accountLabel !== undefined ? { ...routed, accountLabel: plainLabel(routed.accountLabel) } : routed;
  // A server body carries the totals (there, an absent `freeSlots` means nothing was measured, never 0).
  const computed = freeSlotTotals(budgets);
  const freeSlotsMeasured = body.freeSlotsMeasured ?? computed.measured;
  const freeSlots = body.freeSlotsMeasured !== undefined ? body.freeSlots : computed.total;
  // `agenda-off` is the owner turning the account off outright: like a manual off it is never named to an agent (CONTAS.AGENDA-SALVAR keeps that rule).
  const offBySchedule = (body.hiddenFromAgents ?? []).filter(b => b?.agentUse && !b.agentUse.on && b.agentUse.reason !== 'agenda-off')
    .map(b => ({ harness: b.harness, account: b.account, reason: b.agentUse.reason as string }));
  return {
    // A zero nobody measured is left off the row too: a reader takes "0" for "no free slot".
    budgets: budgets.map(b => {
      if (!unmeasuredFreeSlots(b)) return b;
      const { freeSlots: _unknown, ...rest } = b;
      return rest;
    }),
    unmeasured: body.unmeasured ?? [],
    harnesses: body.harnesses ?? {},
    ...(freeSlots !== undefined ? { freeSlots } : {}),
    freeSlotsMeasured,
    freeSlotsByHarness: body.freeSlotsByHarness ?? computed.byHarness,
    freeSlotsByAccount: body.freeSlotsByAccount ?? computed.byAccount,
    liveSessions: body.liveSessions ?? budgets.flatMap(b => b.liveSessions ?? []).filter((s, i, all) => all.findIndex(x => x.id === s.id) === i),
    ...(body.pauseUntil !== undefined ? { pauseUntil: body.pauseUntil } : {}),
    // Accounts the owner's schedule keeps off right now: the id and the reason only, never a label.
    ...(offBySchedule.length ? { offBySchedule } : {}),
    ...(recommendation ? { recommendation } : {}),
    readAt: body.now ?? Date.now(),
  };
}
