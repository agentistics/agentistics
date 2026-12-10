/**
 * harness-providers-tool.ts — PURE argument shaping for the `agentistics_harness_provider*` MCP tools
 * (HARNESS.CONFIG-PELA-INTERFACE S8): the same verbs the Usage → Accounts screen has, for an assistant.
 *
 * The one rule this module exists for: an assistant NEVER passes a key. Every secret field must be a vault reference
 * (`vault://name`, a vault item granted to the calling session); anything else is refused HERE, before a request is
 * made, and the server refuses it again (`hpRawSecretRefusal`) whatever a caller sends. The answer never carries a
 * secret either — at most a key's last four characters, as the engine states it.
 */
import { hpIsVaultRef } from "@agentistics/engine-api";
import { harnessProviderTextIsKey, unionConnected } from "@agentistics/core";

export type Proof = { id: string; token: string } | undefined;
type Args = Record<string, unknown> | undefined;

export class HpToolRefusal extends Error {}

const HARNESSES = ["opencode", "hermes"] as const;
const isHarness = (v: unknown): v is (typeof HARNESSES)[number] => typeof v === "string" && (HARNESSES as readonly string[]).includes(v);

const RAW_REFUSAL = "An assistant may pass only a vault reference (vault://name), never a key. Save the key in the Vault, grant it to this session, then pass vault://<name>. / Um assistente só pode passar uma referência do cofre (vault://nome), nunca uma chave.";

/** PURE. A secret argument → `{ vaultRef }`, or a refusal (a raw value is never forwarded). */
export function vaultOnly(v: unknown, what: string): { vaultRef: string } {
  if (typeof v === "string" && hpIsVaultRef(v)) return { vaultRef: v };
  if (v && typeof v === "object" && typeof (v as { vaultRef?: unknown }).vaultRef === "string" && hpIsVaultRef((v as { vaultRef: string }).vaultRef)) return { vaultRef: (v as { vaultRef: string }).vaultRef };
  throw new HpToolRefusal(`${what}: ${RAW_REFUSAL}`);
}

/**
 * PURE. `fields` for a connection: a field named in `secretKeys` (or whose value looks like a vault reference) must be
 * `vault://…`; a plain field (an Azure resource name, a region) passes as text. A field the caller did not mark, holding
 * something that is neither a reference nor short plain text, is refused — a key in the wrong field is still a key.
 */
export function connectFields(raw: unknown, secretKeys: readonly string[]): Record<string, { vaultRef: string } | string> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HpToolRefusal("fields must be an object of field key → value.");
  const out: Record<string, { vaultRef: string } | string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (secretKeys.includes(k) || (typeof v === "string" && v.startsWith("vault://")) || (v && typeof v === "object")) { out[k] = vaultOnly(v, `field ${k}`); continue; }
    if (typeof v !== "string") throw new HpToolRefusal(`field ${k} must be text or vault://name.`);
    if (looksLikeKey(k, v)) throw new HpToolRefusal(`field ${k}: ${RAW_REFUSAL}`);
    out[k] = v.slice(0, 2048);
  }
  return out;
}

/** PURE. A plain field that is probably a credential (by its name, or by being one long unbroken token). */
export function looksLikeKey(key: string, value: string): boolean {
  if (/key|token|secret|password|credential/i.test(key)) return true;
  return value.length >= 24 && /^[A-Za-z0-9_\-.:+/=]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new HpToolRefusal(`${what} is required.`);
  return v.trim();
};
const publicText = (v: unknown, what: string): string => {
  const text = str(v, what);
  if (harnessProviderTextIsKey(text)) throw new HpToolRefusal(RAW_REFUSAL);
  return text;
};
const harnessArg = (v: unknown): (typeof HARNESSES)[number] => {
  if (!isHarness(v)) throw new HpToolRefusal("harness must be opencode or hermes.");
  return v;
};
const harnessesArg = (v: unknown): string[] | undefined => Array.isArray(v) ? v.filter(isHarness) : undefined;

/** PURE. The connect body. `origin` is always `mcp`; the session proof rides along. */
export function connectBody(a: Args, proof: Proof): Record<string, unknown> {
  const secretKeys = Array.isArray(a?.secretFields) ? (a!.secretFields as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const fields = connectFields(a?.fields, [...secretKeys, "key", "apiKey"]);
  if (typeof a?.key === "string" || (a?.key && typeof a.key === "object")) fields.key = vaultOnly(a.key, "key");
  return {
    providerId: str(a?.providerId, "providerId"), harness: harnessArg(a?.harness ?? "opencode"), methodId: typeof a?.methodId === "string" ? a.methodId : "api",
    fields, origin: "mcp",
    ...(harnessesArg(a?.useIn) ? { useIn: harnessesArg(a?.useIn) } : {}),
    ...(typeof a?.test === "boolean" ? { test: a.test } : {}),
    ...(proof ? { session: proof } : {}),
  };
}

/**
 * PURE. Which route `agentistics_harness_provider_connect` calls. `connectionId` means "give this existing connection to
 * another assistant" (the key already sealed is reused): it takes the assistant and nothing else, so a key passed along
 * is a mistake worth saying rather than one silently dropped. Otherwise it is a new connection.
 */
export function connectCall(a: Args, proof: Proof): { path: string; body: Record<string, unknown> } {
  if (a?.connectionId === undefined || a.connectionId === null || a.connectionId === "") return { path: "/api/harness-providers/connect", body: connectBody(a, proof) };
  const given = ["key", "fields", "secretFields", "providerId", "methodId", "useIn", "test"].filter((k) => a[k] !== undefined);
  if (given.length) throw new HpToolRefusal(`With connectionId only \`harness\` is taken (the key already saved is reused); remove: ${given.join(", ")}.`);
  return { path: "/api/harness-providers/extend", body: idBody(a, proof, { harness: harnessArg(a.harness) }) };
}

/** PURE. The custom-provider body (discover first when `discoverOnly`). */
export function customBody(a: Args, proof: Proof): Record<string, unknown> {
  const baseUrl = str(a?.baseUrl, "baseUrl");
  if (!/^https?:\/\//i.test(baseUrl)) throw new HpToolRefusal("baseUrl must start with http:// or https://.");
  const key = a?.key === undefined || a?.key === null || a?.key === "" ? undefined : vaultOnly(a.key, "key");
  const models = Array.isArray(a?.models) ? (a!.models as unknown[]).filter((m): m is string => typeof m === "string") : undefined;
  for (const model of models ?? []) publicText(model, "model");
  if (typeof a?.id === "string") publicText(a.id, "id");
  return {
    baseUrl, origin: "mcp",
    ...(a?.discoverOnly === true ? {} : { name: publicText(a?.name, "name") }),
    ...(typeof a?.id === "string" ? { id: a.id } : {}),
    ...(key ? { key } : {}),
    ...(models ? { models } : {}),
    ...(harnessesArg(a?.useIn) ? { useIn: harnessesArg(a?.useIn) } : {}),
    ...(proof ? { session: proof } : {}),
  };
}

export function modelsBody(a: Args, proof: Proof): Record<string, unknown> {
  const enabled = a?.enabled === null || a?.enabled === undefined ? null : Array.isArray(a.enabled) ? (a.enabled as unknown[]).filter((m): m is string => typeof m === "string") : null;
  const def = typeof a?.default === "string" && a.default ? a.default : null;
  for (const model of enabled ?? []) publicText(model, "model");
  if (def) publicText(def, "default");
  return { connectionId: str(a?.connectionId, "connectionId"), harness: harnessArg(a?.harness), enabled, default: def, origin: "mcp", ...(proof ? { session: proof } : {}) };
}

export function idBody(a: Args, proof: Proof, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { connectionId: str(a?.connectionId, "connectionId"), ...extra, origin: "mcp", ...(proof ? { session: proof } : {}) };
}

export function oauthStartBody(a: Args, proof: Proof): Record<string, unknown> {
  const inputs: Record<string, string> = {};
  if (a?.inputs && typeof a.inputs === "object") for (const [k, v] of Object.entries(a.inputs as Record<string, unknown>)) if (typeof v === "string") inputs[k] = v;
  return { providerId: str(a?.providerId, "providerId"), methodId: str(a?.methodId, "methodId"), inputs, origin: "mcp", ...(proof ? { session: proof } : {}) };
}

export function oauthFinishBody(a: Args, proof: Proof): Record<string, unknown> {
  return { flowId: str(a?.flowId, "flowId"), ...(typeof a?.code === "string" && a.code ? { code: a.code } : {}), origin: "mcp", ...(proof ? { session: proof } : {}) };
}

const named = (v: unknown): { id: string; label: string }[] => (Array.isArray(v) ? v : [])
  .flatMap((x) => {
    const r = x as { id?: unknown; label?: unknown } | null;
    return typeof r?.id === "string" ? [{ id: r.id, label: typeof r.label === "string" ? r.label : r.id }] : [];
  });

/**
 * PURE. `what: opencode` — the providers configured in OpenCode and what each still has, from the SAME two
 * routes Usage → Accounts reads and the same union. Fields are picked one by one: ids, labels, amounts,
 * currencies and codes; nothing else of either body travels.
 */
export function opencodeProviderAccounts(auth: unknown, balance: unknown): unknown {
  const a = auth as { installed?: unknown; connected?: unknown; agentistics?: unknown } | null;
  const rows = ((balance as { balances?: unknown } | null)?.balances ?? []) as Record<string, unknown>[];
  return {
    installed: a?.installed === true,
    providers: unionConnected(named(a?.connected), named(a?.agentistics)).map(({ id, label }) => {
      const b = Array.isArray(rows) ? rows.find((x) => x?.provider === id) : undefined;
      if (!b) return { id, label, balance: null };
      const amounts = (Array.isArray(b.amounts) ? (b.amounts as Record<string, unknown>[]) : [])
        .map((m) => ({ currency: m.currency, total: m.total, granted: m.granted, toppedUp: m.toppedUp }));
      return {
        id, label,
        balance: { amounts, at: b.at, ...(typeof b.available === "boolean" ? { available: b.available } : {}), ...(typeof b.error === "string" ? { status: b.error } : {}) },
      };
    }),
  };
}

/** PURE. A query string for a GET (the catalogue / one provider's models). */
export function readQuery(a: Args): { kind: "harnesses" | "connections" | "catalog" | "models" | "opencode"; query: string } {
  const kind = a?.what === "catalog" || a?.what === "models" || a?.what === "connections" || a?.what === "opencode" ? a.what : "harnesses";
  const q = new URLSearchParams();
  if (kind === "catalog" || kind === "models") q.set("harness", harnessArg(a?.harness ?? "opencode"));
  if (kind === "catalog" && typeof a?.query === "string" && a.query.trim()) q.set("query", a.query.trim());
  if (kind === "models") q.set("provider", str(a?.providerId, "providerId"));
  return { kind, query: q.toString() };
}

/**
 * PURE. The catalogue, cut to what an assistant can act on: every provider in it is LISTED (the count is the real one),
 * but each row is compact, and past `limit` rows the answer says how many more there are and how to narrow them.
 */
export function compactCatalog(body: unknown, limit = 60): unknown {
  const v = (body as { value?: { providers?: unknown[]; source?: string; harness?: string } } | null)?.value;
  if (!v || !Array.isArray(v.providers)) return body;
  const rows = v.providers.map((p) => {
    const r = p as Record<string, unknown>;
    const methods = Array.isArray(r.methods) ? (r.methods as Record<string, unknown>[]).map((m) => ({
      id: m.id, type: m.type, label: m.label,
      fields: Array.isArray(m.fields) ? (m.fields as Record<string, unknown>[]).map((f) => ({ key: f.key, label: f.label, secret: f.secret, ...(f.optional ? { optional: true } : {}), ...(f.options ? { options: (f.options as { value: string }[]).map((o) => o.value) } : {}) })) : [],
      ...(m.unsupported ? { unsupported: true } : {}),
    })) : [];
    return { id: r.id, name: r.name, sharedId: r.sharedId, modelCount: r.modelCount, connected: r.connected, methods };
  });
  return {
    harness: v.harness, source: v.source, total: rows.length,
    providers: rows.slice(0, limit),
    ...(rows.length > limit ? { more: rows.length - limit, hint: "Pass `query` to narrow (name or id)." } : {}),
  };
}
