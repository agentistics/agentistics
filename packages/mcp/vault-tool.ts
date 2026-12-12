import { VAULT_PASSWORD_MIN_LENGTH, VAULT_PASSWORD_MIN_SPECIAL, VAULT_PASSWORD_RULES, VAULT_PASSWORD_RULE_TEXT } from "@agentistics/core";

/**
 * COFRE.DESBLOQUEIO — what the MCP says about the vault. PURE: it reduces the body of `GET /api/vault`
 * (the very view the `/vault` page draws) to an ALLOWLIST — never a spread-and-delete, so a field the
 * view gains later does not reach an agent by default. It carries facts about HOW the vault is
 * protected and never anything held inside it: no secret, no item list, no key id, no file path.
 *
 * Deliberately NOT tools: enrolling a way to confirm, unlocking, and generating a vault password. Each
 * of those either raises a confirmation only a person can give (Touch ID, Windows Hello, a key) or
 * would carry the vault password through an agent's transcript — a secret in clear, which this
 * product refuses everywhere. An agent reads the state and the rules, and may LOCK (locking only
 * reduces exposure, and the server's gate asks nothing for it).
 */

/** A way to confirm "it is you" that this machine offers (the server's `unlockMethodsFor`). */
export interface VaultMethodOffer { id: string; advanced: boolean }

export interface VaultStatusAnswer {
  /** `open` | `locked` | `uninitialized` | `corrupt` | `protector-lost`. */
  state: string;
  /** The ways to confirm this vault already uses (`touchid`, `hello`, `password`, `fido2`). */
  confirmsWith: string[];
  /** What this machine offers; `advanced` marks the security key (only when its tools are present). */
  offered: VaultMethodOffer[];
  /** True when the vault still carries an old app-code record: it is no longer asked anywhere, and
   *  is deleted as soon as a way to confirm is chosen. */
  legacyAppCode: boolean;
  /** Whether the 24-word recovery key exists. Never the words. */
  recoveryKey: boolean;
  autoLockMinutes: number | null;
  /** The rules a vault password must meet — the same table the page's live checklist and the
   *  server's refusal read (`@agentistics/core` vaultPassword.ts). */
  passwordRules: { minLength: number; minSpecial: number; rules: { id: string; en: string; pt: string }[] };
  /** Who decides: what a person has to do on the machine, said once. */
  note: string;
  /**
   * ENTREGA.GARANTIDA S0d: the delivery owner-proof mode (`legacy` | `required`, and `tampered` when a file around it was
   * edited, so it is read as `required`), the guarantee rules, and whether guards.json / guarantees.json carry
   * agentistics' seal. Absent when the server could not say (an older server).
   */
  delivery?: { ownerProof: { mode: string; tampered?: string }; guarantees: { rules: Record<string, string>; tampered?: string }; guards: { tampered?: string } };
}

/** PURE. `GET /api/deliveries/integrity`'s answer, kept only when it has the expected shape. */
export function deliveryIntegrityOf(body: unknown): VaultStatusAnswer["delivery"] | undefined {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, any>;
  if (!b.ownerProof || typeof b.ownerProof.mode !== "string" || !b.guarantees || typeof b.guarantees.rules !== "object" || !b.guards) return undefined;
  return { ownerProof: b.ownerProof, guarantees: b.guarantees, guards: b.guards };
}

const PRESENCE = new Set(["touchid", "hello", "password", "fido2"]);

const rules = () => ({
  minLength: VAULT_PASSWORD_MIN_LENGTH,
  minSpecial: VAULT_PASSWORD_MIN_SPECIAL,
  rules: VAULT_PASSWORD_RULES.map(id => ({ id, ...VAULT_PASSWORD_RULE_TEXT[id] })),
});

/** The body of `GET /api/vault` — a view, or `{needsStepUp, view}` when the list owes a proof. */
export function vaultStatusTool(body: unknown): VaultStatusAnswer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const v = (b.view && typeof b.view === "object" ? b.view : b) as Record<string, unknown>;
  const wrappers = Array.isArray(v.wrappers) ? v.wrappers.filter((w): w is string => typeof w === "string") : [];
  const offered = Array.isArray(v.unlockMethods)
    ? v.unlockMethods.flatMap(m => {
      const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
      return typeof o.id === "string" && PRESENCE.has(o.id) ? [{ id: o.id, advanced: o.advanced === true }] : [];
    })
    : [];
  const state = typeof v.state === "string" ? v.state : typeof b.state === "string" ? b.state : "unknown";
  return {
    state,
    confirmsWith: wrappers.filter(w => PRESENCE.has(w)),
    offered,
    legacyAppCode: v.legacyAppCode === true,
    recoveryKey: typeof v.recoveryCreatedAt === "string" && v.recoveryCreatedAt.length > 0,
    autoLockMinutes: typeof v.autoLockMinutes === "number" ? v.autoLockMinutes : null,
    passwordRules: rules(),
    note: "Setting up, unlocking and confirming are done by the person on the /vault page or with `agentop vault`; an agent never handles the vault password or the 24 words.",
  };
}

/** COFRE.M3: the three places as the tool reports them — references only, never a value. */
export interface VaultPlacesAnswer {
  personal: { state: string; note: string };
  workspace: { state: string; refs: { ref: string; name: string; kind: string }[] };
  organization: { state: string; refs: { ref: string; name: string; kind: string }[] };
  note: string;
}

/**
 * PURE. `GET /api/vault` (the personal state) + `GET /api/vault/personal/places` (organization and workspace names:
 * names, ids and kinds only) → the three places. `unpaired` = this machine is not signed in to the Cloud: only the
 * personal place exists. `locked` = the Cloud login is sealed by the personal vault, which is locked: no names until
 * the person unlocks it (the state is reported as is, with no keys). Personal item names are never listed here — they are the person's.
 */
export function vaultPlacesTool(statusBody: unknown, placesBody: unknown): VaultPlacesAnswer {
  const status = vaultStatusTool(statusBody);
  const p = (placesBody && typeof placesBody === "object" ? placesBody : {}) as Record<string, unknown>;
  const state = typeof p.state === "string" ? p.state : "unavailable";
  const keys = Array.isArray(p.keys) ? p.keys as Record<string, unknown>[] : [];
  const of = (place: "org" | "ws") => keys
    .filter(k => k && k.place === place && typeof k.ref === "string" && /^vault:\/\/(org|ws)\.[a-z0-9_.-]{1,100}$/i.test(k.ref))
    .map(k => ({ ref: k.ref as string, name: typeof k.name === "string" ? k.name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").slice(0, 120) : "", kind: typeof k.kind === "string" ? k.kind : "" }));
  const remote = state === "cloud" ? "signed-in" : state;
  return {
    personal: { state: status.state, note: "Your own vault on this computer; its names are the person's, granted per session from the `:vault` picker." },
    workspace: { state: remote, refs: of("ws") },
    organization: { state: remote, refs: of("org") },
    note: "A reference reaches a session only when the person grants it. Ask with what=request-grant; the person sees the request on the \"an agent wants to use a secret\" card. Organization and workspace keys are always use-only: no tool ever returns their value.",
  };
}

/** PURE. The body of an ask: the references as the agent wrote them, a one-line reason, and the session's proof. */
export function grantRequestBody(a: Record<string, unknown> | undefined, proof: { id: string; token: string } | undefined): Record<string, unknown> {
  if (!proof) throw new Error("Only a session agentistics started can ask for vault references (no session identity here).");
  const refs = Array.isArray(a?.refs) ? (a!.refs as unknown[]).filter((r): r is string => typeof r === "string") : [];
  if (refs.length === 0 || refs.some(r => !/^vault:\/\/[A-Za-z0-9_.-]{1,120}$/.test(r))) throw new Error("refs must be a list of vault:// references (vault://name, vault://ws.name, vault://org.name).");
  return { refs, reason: typeof a?.reason === "string" ? a.reason.slice(0, 200) : "", sessionId: proof.id, sessionToken: proof.token };
}
