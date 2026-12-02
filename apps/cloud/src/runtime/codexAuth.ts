// The parts of Codex for cloud orgs (src/runtime/codex.ts) that only read Codex's output, its saved sign-in and the person's paste:
// no bindings, so test/runtime/codex.test.ts runs them under node --test.

/** A model id as Codex's `model/list` names it. */
export const CODEX_MODEL = /^[a-zA-Z0-9._-]{1,64}$/;
/** Codex's reasoning efforts (handlemotion/dorks apps/server services/models.ts). */
export const CODEX_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type CodexEffort = (typeof CODEX_EFFORTS)[number];

/** Codex's own OAuth client (the one `codex login` and `account/login/start` use); its refresh goes to the same issuer. */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CODEX_ISSUER = "https://auth.openai.com";
const AUTH_CLAIMS = "https://api.openai.com/auth";

export class CodexError extends Error {
  readonly status: 400 | 403 | 409 | 412 | 502 | 503;
  readonly code: string;
  constructor(status: 400 | 403 | 409 | 412 | 502 | 503, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A JWT's claims, unverified: only for the org's own saved sign-in (expiry, account, email, plan). */
export function jwtClaims(token: string): Json {
  try {
    const part = (token.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(part + "=".repeat((4 - (part.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return obj(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return {};
  }
}

/** What a sandbox's Codex signs in with (configure's `codexAuth`, `chatgptAuthTokens`): never the refresh token. */
export interface CodexAuth {
  accessToken: string;
  accountId: string;
  planType: string | null;
}

/** Codex's `auth.json` as its sign-in saved it (sealed as the org secret CODEX_AUTH_JSON): its tokens, or null when it is not one. */
export function parseSavedAuth(raw: string | undefined): { file: Json; access: string; refresh: string; id: string; accountId: string } | null {
  if (!raw) return null;
  try {
    const file = obj(JSON.parse(raw));
    const tokens = obj(file.tokens);
    const access = str(tokens.access_token);
    const refresh = str(tokens.refresh_token);
    const accountId = str(tokens.account_id) ?? str(obj(jwtClaims(access ?? "")[AUTH_CLAIMS]).chatgpt_account_id);
    return access && refresh && accountId ? { file, access, refresh, id: str(tokens.id_token) ?? "", accountId } : null;
  } catch {
    return null;
  }
}

export function authOf(saved: { access: string; accountId: string }): CodexAuth {
  return { accessToken: saved.access, accountId: saved.accountId, planType: str(obj(jwtClaims(saved.access)[AUTH_CLAIMS]).chatgpt_plan_type) };
}

/** Settings' codexAccount: the ChatGPT account the org signed in with. */
export function accountOf(saved: { access: string; id: string }): { email: string | null; plan: string | null } {
  const claims = jwtClaims(saved.id);
  return { email: str(claims.email), plan: str(obj(claims[AUTH_CLAIMS]).chatgpt_plan_type) ?? str(obj(jwtClaims(saved.access)[AUTH_CLAIMS]).chatgpt_plan_type) };
}

/** Seconds until the access token expires (its `exp`), or -1 when it has none. */
export function expiresIn(access: string, nowMs = Date.now()): number {
  const exp = Number(jwtClaims(access).exp ?? 0);
  return exp ? exp - nowMs / 1000 : -1;
}

/** The saved sign-in after a refresh: the new tokens over the old (a refresh may not rotate every one), and when. */
export function refreshedFile(file: Json, r: { id_token?: unknown; access_token?: unknown; refresh_token?: unknown }, nowMs = Date.now()): Json {
  const tokens = obj(file.tokens);
  return {
    ...file,
    tokens: {
      ...tokens,
      ...(str(r.id_token) ? { id_token: r.id_token } : {}),
      ...(str(r.access_token) ? { access_token: r.access_token } : {}),
      ...(str(r.refresh_token) ? { refresh_token: r.refresh_token } : {}),
    },
    last_refresh: new Date(nowMs).toISOString(),
  };
}

/** A refusal that means the sign-in is gone (expired, reused or revoked refresh token), not a passing failure. */
export function refreshRevoked(status: number, body: unknown): boolean {
  if (status === 401) return true;
  const b = obj(body);
  const code = str(obj(b.error).code) ?? str(b.error) ?? str(b.code) ?? "";
  return status === 400 && /invalid_grant|refresh_token_(expired|reused|invalidated)/.test(code);
}

/** The `account/login/start` answer in the sign-in's app-server output (the line with id 2): OpenAI's page. */
export function authUrlOf(out: string): string | null {
  for (const line of out.split("\n")) {
    try {
      const m = obj(JSON.parse(line));
      if (m.id !== 2) continue;
      const url = str(obj(m.result).authUrl);
      return url && url.startsWith(`${CODEX_ISSUER}/`) ? url : null;
    } catch {}
  }
  return null;
}

/** The address the browser ended on must be Codex's own listener for this sign-in (port, path, state) with OpenAI's code. */
export function checkCallback(signInUrl: string, pasted: string): string {
  let at: URL;
  const text = pasted.trim();
  try {
    // Some address bars copy without the scheme (`localhost:1455/auth/callback?…`).
    at = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new CodexError(400, "invalid", "Paste the whole address from the browser’s address bar.");
  }
  const page = new URL(signInUrl);
  const redirect = new URL(page.searchParams.get("redirect_uri") ?? "http://invalid");
  const state = page.searchParams.get("state");
  if (
    at.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(at.hostname) ||
    at.port !== redirect.port ||
    at.pathname !== redirect.pathname ||
    (state !== null && at.searchParams.get("state") !== state)
  )
    throw new CodexError(400, "invalid", "That isn’t the address the ChatGPT sign-in ended on.");
  if (at.searchParams.get("error")) throw new CodexError(400, "invalid", "OpenAI did not approve the sign-in. Press Try again.");
  if (!at.searchParams.get("code")) throw new CodexError(400, "invalid", "That isn’t the address the ChatGPT sign-in ended on.");
  return `http://127.0.0.1:${redirect.port}${at.pathname}${at.search}`;
}

export interface CodexModelChoice {
  model: string;
  name: string;
  description?: string;
  efforts: CodexEffort[];
}

/** `model/list`'s answer (the line with id 2) as the new-session menu's choices, as the bridge reports them (agent_models). */
export function parseModelList(out: string): CodexModelChoice[] {
  for (const line of out.split("\n")) {
    let m: Json;
    try {
      m = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (m.id !== 2) continue;
    return cleanModels(obj(m.result).data);
  }
  return [];
}

/** Choices from Codex (`model/list` entries) or from a bridge's agent_models frame: well-formed, deduped, at most 100. */
export function cleanModels(list: unknown): CodexModelChoice[] {
  const out: CodexModelChoice[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const e = obj(raw);
    const id = str(e.model) ?? str(e.id) ?? "";
    if (!CODEX_MODEL.test(id) || out.some((x) => x.model === id)) continue;
    const efforts = (Array.isArray(e.supportedReasoningEfforts) ? e.supportedReasoningEfforts.map((x) => obj(x).reasoningEffort) : Array.isArray(e.efforts) ? e.efforts : []).filter(
      (x): x is CodexEffort => typeof x === "string" && (CODEX_EFFORTS as readonly string[]).includes(x),
    );
    const name = (str(e.displayName) ?? str(e.name) ?? id).trim().slice(0, 80) || id;
    const description = (str(e.description) ?? "").trim().slice(0, 200);
    out.push({ model: id, name, ...(description ? { description } : {}), efforts: [...new Set(efforts)] });
    if (out.length === 100) break;
  }
  return out;
}

/**
 * A Codex model and effort for a new session (handlemotion/dorks services/models.ts validCodexModel): one the plan offers when its
 * list is known, any well-formed one before that. No model: Codex's default (null). No effort: high, or the model's highest.
 */
export function codexChoice(choices: CodexModelChoice[], model: unknown, effort: unknown): { model: string; effort: string } | null {
  if (model === undefined || model === null || model === "") {
    if (effort !== undefined && effort !== null && effort !== "") throw new CodexError(400, "invalid", "a Codex effort needs its model");
    return null;
  }
  if (typeof model !== "string" || !CODEX_MODEL.test(model)) throw new CodexError(400, "invalid", "not a Codex model");
  if (effort !== undefined && effort !== null && effort !== "" && (typeof effort !== "string" || !(CODEX_EFFORTS as readonly string[]).includes(effort)))
    throw new CodexError(400, "invalid", "not a Codex effort");
  const choice = choices.find((c) => c.model === model);
  if (choices.length && !choice) throw new CodexError(400, "invalid", `${model} is not offered by this ChatGPT plan`);
  const efforts: string[] = choice?.efforts ?? [];
  const e = (effort as string) || (!efforts.length || efforts.includes("high") ? "high" : efforts.at(-1)!);
  if (efforts.length && !efforts.includes(e)) throw new CodexError(400, "invalid", `${choice!.name} does not support ${e} effort`);
  return { model, effort: e };
}
