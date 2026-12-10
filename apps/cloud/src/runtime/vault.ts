// The vault (docs/vault.md): an org's logins, secrets, cards and notes, at two levels: shared with the org, or personal to one member.
// Each item's values are one JSON object sealed under the org's key (src/runtime/secrets.ts sealOrg) with the item's id and owner as
// additional data: a D1 dump opens nothing, and a row copied to another item, member or scope does not open either. Listing never
// opens a value, so it is one indexed read.
//
// People manage items in Settings › Vault (src/runtime/vault-api.ts). An agent never reads one: it lists names and kinds (op vault,
// action list), and asks to use, save or delete items. Every ask is an Allow / Deny card in the chat (vault_request, then
// vault_decision, as note commands: src/runtime/chatCards.ts), answered by the member who started the session or an org owner or
// admin, and a personal item only by its owner. An allowed use copies the items' fields into the session's secure inputs
// (runtime_input_values, src/runtime/inputs.ts), so the bridge fills them in as {{secret:NAME}} and scrubs them from output exactly as it
// does a value the owner typed. An allowed save takes its values from the session's secure inputs; the agent names them, never sees them.
import {
  INPUT_NAME,
  MAX_VAULT_FIELDS,
  MAX_VAULT_ITEMS,
  MAX_VAULT_TITLE,
  MAX_VAULT_USE,
  MAX_VAULT_VALUE,
  VAULT_FIELD_KEY,
  VAULT_NAME,
  VAULT_TEMPLATES,
  freeVaultName,
  hostOfUrl,
  parseHosts,
  vaultField,
  vaultKind,
  vaultNameFrom,
  vaultRef,
  vaultRefs,
  vaultScope,
  type VaultAction,
  type VaultField,
  type VaultItemView,
  type VaultKind,
  type VaultRequestItem,
  type VaultScope,
} from "@dorks/shared";
import { publishSettings, realtimeFromEnv } from "../realtime/index.ts";
import { can, orgRole, workspaceRole } from "../teams";
import { sessionCard } from "./chatCards";
import type { RuntimeEnv } from "./env";
import { canAnswerInput, inputValues, sealInput } from "./inputs";
import type { SessionRow } from "./lifecycle";
import { openOrg, sealOrg, SecretsUnavailable } from "./secrets";
import { sitesOf } from "./secretSites";

export const VAULT_REQUEST_TTL_MS = 30 * 60_000;
export const MAX_VAULT_WAIT_MS = 8_000;
const MAX_REASON = 500;
const MAX_URL = 500;
/** The runtime_timers name that expires a request (src/runtime/timers.ts). */
export const VAULT_EXPIRY_TIMER = "vault_expiry:";

export class VaultError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  constructor(
    readonly code: "invalid" | "forbidden" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.status = ({ invalid: 400, forbidden: 403, not_found: 404, conflict: 409 } as const)[code];
  }
}

type ItemRow = {
  id: string;
  org_id: string;
  owner_id: string | null;
  owner_key: string;
  name: string;
  title: string;
  kind: VaultKind;
  url: string | null;
  fields: string;
  value_enc: string;
  created_by: string | null;
  updated_at: number;
  last_used_at: number | null;
};

type Values = Record<string, string>;
const isAdmin = (role: string | null | undefined) => can(role, { server: ["manage"] });
const scopeOf = (r: Pick<ItemRow, "owner_id">): VaultScope => (r.owner_id ? "personal" : "shared");
const fieldsOf = (r: Pick<ItemRow, "fields">) => JSON.parse(r.fields) as VaultField[];
/** The additional data a row's values are sealed with: its id and its owner, so neither can change under it. */
const purposeOf = (r: Pick<ItemRow, "id" | "owner_id">) => `vault|${r.id}|${r.owner_id ?? "shared"}`;

/** Who may change or delete an item: a personal one, its owner; a shared one, who made it or an owner or admin of the org. */
export const canEditItem = (r: Pick<ItemRow, "owner_id" | "created_by">, userId: string | null, role: string | null | undefined) =>
  r.owner_id ? r.owner_id === userId : (!!userId && r.created_by === userId) || isAdmin(role);

function view(r: ItemRow, userId: string | null, role: string | null | undefined): VaultItemView {
  const fields = fieldsOf(r);
  return {
    id: r.id,
    name: r.name,
    title: r.title,
    kind: r.kind,
    scope: scopeOf(r),
    url: r.url,
    fields,
    refs: vaultRefs({ name: r.name, kind: r.kind, fields }),
    createdBy: r.created_by,
    updatedAt: r.updated_at,
    lastUsedAt: r.last_used_at,
    canEdit: canEditItem(r, userId, role),
  };
}

const seal = (env: RuntimeEnv, orgId: string, r: Pick<ItemRow, "id" | "owner_id">, values: Values) => sealOrg(env, orgId, purposeOf(r), JSON.stringify(values));
/** An item's values. A row that does not open (moved to another item, member or scope; another key) is refused, never guessed at. */
async function open(env: RuntimeEnv, r: ItemRow): Promise<Values> {
  try {
    return JSON.parse(await openOrg(env, r.org_id, purposeOf(r), r.value_enc)) as Values;
  } catch (e) {
    if (e instanceof SecretsUnavailable) throw e;
    throw new VaultError("conflict", `${r.title} could not be decrypted.`);
  }
}

const COLUMNS = "id, org_id, owner_id, owner_key, name, title, kind, url, fields, value_enc, created_by, updated_at, last_used_at";
/** Items `userId` can see: the org's shared ones and their own. A null user sees the shared ones only. */
const VISIBLE = "org_id = ? and owner_key in ('', ?)";

const itemRow = (env: RuntimeEnv, orgId: string, id: string) => env.DB.prepare(`select ${COLUMNS} from vault_items where id = ? and org_id = ?`).bind(id, orgId).first<ItemRow>();

async function visibleItem(env: RuntimeEnv, orgId: string, userId: string | null, id: string) {
  const r = await itemRow(env, orgId, id);
  return r && (!r.owner_id || r.owner_id === userId) ? r : null;
}

// ---------------------------------------------------------------- checks

const text = (v: unknown, what: string, max: number) => {
  if (typeof v !== "string" || !v.trim()) throw new VaultError("invalid", `${what} is required.`);
  if (v.length > max) throw new VaultError("invalid", `${what} is longer than ${max} characters.`);
  return v.trim();
};

function checkUrl(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > MAX_URL) throw new VaultError("invalid", "url must be a web address.");
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    return u.toString();
  } catch {
    throw new VaultError("invalid", "url must be an http or https address.");
  }
}

function checkKind(v: unknown): VaultKind {
  const k = vaultKind.safeParse(v);
  if (!k.success) throw new VaultError("invalid", "kind must be secret, login, card or note.");
  return k.data;
}

function checkScope(v: unknown, fallback?: VaultScope): VaultScope {
  if (v === undefined && fallback) return fallback;
  const s = vaultScope.safeParse(v);
  if (!s.success) throw new VaultError("invalid", "scope must be personal or shared.");
  return s.data;
}

/** An item's fields: the kind's template, or the ones given (an item saved from a secure input keeps the request's). */
function checkFields(kind: VaultKind, raw: unknown): VaultField[] {
  if (raw === undefined) return VAULT_TEMPLATES[kind];
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_VAULT_FIELDS) throw new VaultError("invalid", `fields must list 1 to ${MAX_VAULT_FIELDS} fields.`);
  const fields = raw.map((f, i) => {
    const p = vaultField.safeParse(f);
    if (!p.success) throw new VaultError("invalid", `fields[${i}] needs a key (a letter, then letters, digits or _), a label and a kind (text, email or secret).`);
    return p.data;
  });
  if (new Set(fields.map((f) => f.key)).size !== fields.length) throw new VaultError("invalid", "Field keys must be unique.");
  return fields;
}

/** The values for `fields`. `partial`: an edit, where a field left out (or empty) keeps its value. */
function checkValues(fields: VaultField[], raw: unknown, partial: boolean): Values {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new VaultError("invalid", "values must be an object of field key to value.");
  const given = raw as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!fields.some((f) => f.key === k)) throw new VaultError("invalid", `${k} is not a field of this item.`);
  const out: Values = {};
  for (const f of fields) {
    const v = given[f.key];
    if (v !== undefined && typeof v !== "string") throw new VaultError("invalid", `${f.label} must be text.`);
    // A secret is kept exactly as typed (a password may start or end with a space); the rest lose stray whitespace.
    const value = typeof v === "string" ? (f.kind === "secret" ? v : v.trim()) : "";
    if (value.length > MAX_VAULT_VALUE) throw new VaultError("invalid", `${f.label} is too long.`);
    if (value) out[f.key] = value;
    else if (!partial && !f.optional) throw new VaultError("invalid", `${f.label} is required.`);
  }
  return out;
}

// ---------------------------------------------------------------- items (Settings › Vault, and an allowed save)

/** What `userId` sees: the shared items and their own, without values. */
export async function listVault(env: RuntimeEnv, orgId: string, userId: string | null, role: string | null | undefined) {
  const { results } = await env.DB.prepare(`select ${COLUMNS} from vault_items where ${VISIBLE} order by title collate nocase, name`)
    .bind(orgId, userId ?? "")
    .all<ItemRow>();
  return results.map((r) => view(r, userId, role));
}

type NewItem = { owner: string | null; name?: unknown; title: string; kind: VaultKind; url: string | null; fields: VaultField[]; values: Values; by: string | null };

async function insertItem(env: RuntimeEnv, orgId: string, it: NewItem): Promise<ItemRow> {
  const ownerKey = it.owner ?? "";
  const count = await env.DB.prepare("select count(*) as n from vault_items where org_id = ?").bind(orgId).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_VAULT_ITEMS) throw new VaultError("conflict", `The team's vault is full (${MAX_VAULT_ITEMS} items). Delete ones you no longer need first.`);
  let name: string;
  if (it.name !== undefined && it.name !== null && it.name !== "") {
    if (typeof it.name !== "string" || !VAULT_NAME.test(it.name)) throw new VaultError("invalid", "name must be a lowercase letter, then lowercase letters, digits or _ (at most 32).");
    name = it.name;
  } else {
    const base = vaultNameFrom(it.title);
    const { results } = await env.DB.prepare("select name from vault_items where org_id = ? and owner_key = ? and name like ?")
      .bind(orgId, ownerKey, `${base.slice(0, 24)}%`)
      .all<{ name: string }>();
    name = freeVaultName(base, new Set(results.map((r) => r.name)));
  }
  const now = Date.now();
  const r: ItemRow = {
    id: crypto.randomUUID(),
    org_id: orgId,
    owner_id: it.owner,
    owner_key: ownerKey,
    name,
    title: it.title,
    kind: it.kind,
    url: it.url,
    fields: JSON.stringify(it.fields),
    value_enc: "",
    created_by: it.by,
    updated_at: now,
    last_used_at: null,
  };
  r.value_enc = await seal(env, orgId, r, it.values);
  try {
    await env.DB.prepare(
      "insert into vault_items (id, org_id, owner_id, owner_key, name, title, kind, url, fields, value_enc, created_by, created_at, updated_by, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(r.id, orgId, r.owner_id, ownerKey, name, r.title, r.kind, r.url, r.fields, r.value_enc, it.by, now, it.by, now)
      .run();
  } catch (e) {
    if (e instanceof Error && /UNIQUE/i.test(e.message)) throw new VaultError("conflict", `There is already an item named ${name} in this vault.`);
    throw e;
  }
  return r;
}

/** Members' apps read the vault again (Settings › Vault), as after any settings change. */
async function publishVault(env: RuntimeEnv, orgId: string) {
  try {
    await publishSettings(env, orgId);
  } catch (e) {
    console.error("vault: feed publish failed", e instanceof Error ? e.message : e);
  }
}

/** A member adds an item: {scope, kind, title, name?, url?, fields?, values}. Any member may add a shared one. */
export async function createVaultItem(env: RuntimeEnv, orgId: string, userId: string, role: string | null, body: Record<string, unknown>) {
  const kind = checkKind(body.kind);
  const scope = checkScope(body.scope);
  const title = text(body.title, "title", MAX_VAULT_TITLE);
  const url = checkUrl(body.url);
  const fields = checkFields(kind, body.fields);
  const values = checkValues(fields, body.values, false);
  const r = await insertItem(env, orgId, { owner: scope === "personal" ? userId : null, name: body.name, title, kind, url, fields, values, by: userId });
  await publishVault(env, orgId);
  return view(r, userId, role);
}

/** {title?, url?, values?}: values given replace those fields, the rest keep theirs. */
export async function updateVaultItem(env: RuntimeEnv, orgId: string, userId: string, role: string | null, id: string, body: Record<string, unknown>) {
  const r = await visibleItem(env, orgId, userId, id);
  if (!r) throw new VaultError("not_found", "No such vault item.");
  if (!canEditItem(r, userId, role)) throw new VaultError("forbidden", "Only who added this item, or an owner or admin of the team, can change it.");
  const title = body.title === undefined ? r.title : text(body.title, "title", MAX_VAULT_TITLE);
  const url = body.url === undefined ? r.url : checkUrl(body.url);
  let enc = r.value_enc;
  if (body.values !== undefined) {
    const next = { ...(await open(env, r)), ...checkValues(fieldsOf(r), body.values, true) };
    enc = await seal(env, orgId, r, next);
  }
  const { meta } = await env.DB.prepare("update vault_items set title = ?, url = ?, value_enc = ?, updated_by = ?, updated_at = ? where id = ? and value_enc = ? and updated_at = ?")
    .bind(title, url, enc, userId, Date.now(), r.id, r.value_enc, r.updated_at)
    .run();
  if (meta.changes !== 1) throw new VaultError("conflict", "Someone changed this item meanwhile. Try again.");
  // New values: sessions that were allowed the old ones lose them (rotating a leaked password must actually revoke it).
  if (enc !== r.value_enc) {
    const revoke = revokeCopies(env, orgId, [r]);
    if (revoke.length) await env.DB.batch(revoke);
  }
  await publishVault(env, orgId);
  return view({ ...r, title, url, value_enc: enc, updated_at: Date.now() }, userId, role);
}

export async function deleteVaultItem(env: RuntimeEnv, orgId: string, userId: string, role: string | null, id: string) {
  const r = await visibleItem(env, orgId, userId, id);
  if (!r) throw new VaultError("not_found", "No such vault item.");
  if (!canEditItem(r, userId, role)) throw new VaultError("forbidden", "Only who added this item, or an owner or admin of the team, can delete it.");
  await env.DB.batch([env.DB.prepare("delete from vault_items where id = ?").bind(r.id), ...revokeCopies(env, orgId, [r])]);
  await publishVault(env, orgId);
}

/**
 * A secure input the owner chose to keep ("Save to vault" on the form, src/runtime/inputs.ts answerInput): a new item in their
 * personal vault or the org's, made from the values they just typed. One-time codes never get here.
 */
export async function saveInputToVault(env: RuntimeEnv, orgId: string, userId: string, scope: VaultScope, it: { title: string; kind: VaultKind; fields: VaultField[]; values: Values }) {
  const r = await insertItem(env, orgId, {
    owner: scope === "personal" ? userId : null,
    title: it.title.slice(0, MAX_VAULT_TITLE),
    kind: it.kind,
    url: null,
    fields: it.fields,
    values: it.values,
    by: userId,
  });
  await publishVault(env, orgId);
  return r.name;
}

// ---------------------------------------------------------------- the agent (bridge op vault)

type ReqItem = VaultRequestItem & { id?: string };
type SavePayload = { title: string; kind: VaultKind; scope: VaultScope; url: string | null; name: string | null; fields: Array<VaultField & { from: string }>; existingId: string | null };
/** A pi dork's use: the hosts each item's values may go to (its saved address's, then those the dork named), as the card showed them. */
type UsePayload = { hosts: Record<string, string[]> };
type ReqRow = {
  id: string;
  session_id: string;
  org_id: string;
  user_id: string | null;
  action: VaultAction;
  items: string;
  payload: string | null;
  reason: string | null;
  status: "pending" | "allowed" | "denied" | "expired" | "failed";
  failure: string | null;
  refs: string | null;
  expires_at: number;
  /** Set when someone answered: the request stays `pending` until what they allowed has run, then takes its final status. */
  decided_at?: number | null;
};
type Session = SessionRow & { created_by?: string | null };

export type VaultResult = { requestId: string; action: VaultAction; status: ReqRow["status"]; items: VaultRequestItem[]; refs?: string[]; failure?: string };

/** The member whose personal vault this session may name: the one who started it. */
const starterOf = (s: Session) => s.created_by ?? null;
/** Whose personal items the session's agent may ask for: its starter's, while they are still on the team (a member who left keeps none). */
async function personalOwner(env: RuntimeEnv, s: Session) {
  const u = starterOf(s);
  return u && (await orgRole(env.DB, s.org_id, u)) ? u : null;
}

/**
 * Takes back what allowed uses copied out of these items: each copy is a session secure input written by performUse with the
 * use's request id. Run when an item is deleted, its values change or its owner leaves, so a revoked credential stops working in
 * every session that used it (the bridge drops values the backend no longer holds on its next refresh).
 */
function revokeCopies(env: RuntimeEnv, orgId: string, rows: Array<Pick<ItemRow, "id" | "name" | "kind" | "fields">>): D1PreparedStatement[] {
  // Only this item's own references: one use can allow several items under one request id, and the others stay allowed.
  return rows.flatMap((row) => {
    const refs = vaultRefs({ name: row.name, kind: row.kind, fields: fieldsOf(row) });
    if (!refs.length) return [];
    return [
      env.DB.prepare(
        `delete from runtime_input_values where name in (${refs.map(() => "?").join(", ")}) and request_id in (select vr.id from vault_requests vr, json_each(vr.items) j where vr.org_id = ? and vr.action = 'use' and json_extract(j.value, '$.id') = ?)`,
      ).bind(...refs, orgId, row.id),
    ];
  });
}

/** Where each value the session holds came from: a vault use (already in the vault), or a secure input field of some kind. */
async function heldSources(env: RuntimeEnv, s: Session) {
  const { results } = await env.DB.prepare(
    "select v.name, q.fields as input_fields, exists (select 1 from vault_requests vr where vr.id = v.request_id) as from_vault from runtime_input_values v left join runtime_input_requests q on q.id = v.request_id where v.session_id = ?",
  )
    .bind(s.id)
    .all<{ name: string; input_fields: string | null; from_vault: number }>();
  const out = new Map<string, { fromVault: boolean; otp: boolean }>();
  for (const r of results) {
    let otp = false;
    try {
      otp = (JSON.parse(r.input_fields ?? "[]") as Array<{ name?: string; kind?: string }>).some((f) => f.name === r.name && f.kind === "otp");
    } catch {}
    out.set(r.name, { fromVault: !!r.from_vault, otp });
  }
  return out;
}

/** A save may only keep what the person typed into a secure input: not a copy of a vault item (that would move a personal item to the team, or duplicate it), and never a one-time code. */
function checkSource(from: string, src: { fromVault: boolean; otp: boolean } | undefined) {
  if (!src) throw new VaultError("not_found", `This worker holds no value named ${from}. Ask for it with input_request first.`);
  if (src.fromVault) throw new VaultError("invalid", `${from} came from the vault: it is already kept there and cannot be saved again.`);
  if (src.otp) throw new VaultError("invalid", `${from} is a one-time code: those are never kept.`);
}
const reqRow = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from vault_requests where id = ?").bind(id).first<ReqRow>();
const cardItems = (items: ReqItem[]): VaultRequestItem[] =>
  items.map(({ name, title, kind, scope, replaces, sources }) => ({ name, title, kind, scope, ...(replaces ? { replaces } : {}), ...(sources?.length ? { sources } : {}) }));

function resultOf(r: ReqRow): VaultResult {
  return {
    requestId: r.id,
    action: r.action,
    status: r.status,
    items: cardItems(JSON.parse(r.items) as ReqItem[]),
    ...(r.refs ? { refs: JSON.parse(r.refs) as string[] } : {}),
    ...(r.failure ? { failure: r.failure } : {}),
  };
}

async function publish(env: RuntimeEnv, r: { org_id: string; session_id: string }) {
  try {
    await realtimeFromEnv(env)?.publishFeed(r.org_id, { t: "dork", dorkId: r.session_id });
  } catch (e) {
    console.error("vault: feed publish failed", e instanceof Error ? e.message : e);
  }
}

const decisionCard = (env: RuntimeEnv, r: Pick<ReqRow, "id" | "session_id">, status: Exclude<ReqRow["status"], "pending">, extra: { refs?: string[]; reason?: string } = {}) =>
  sessionCard(env, r.session_id, [{ type: "vault_decision", requestId: r.id, status, ...extra }], `vault|${r.id}|decision`);

/** How long an Allow may take to run before the request counts as failed (the Worker that ran it died midway). */
const CLAIM_TIMEOUT_MS = 60_000;

/** A pending request past its time is expired, settled on read and by its timer; an Allow that never finished is failed. */
async function current(env: RuntimeEnv, r: ReqRow | null): Promise<ReqRow | null> {
  if (r && r.status === "pending" && r.decided_at && r.decided_at <= Date.now() - CLAIM_TIMEOUT_MS) {
    const failure = "The vault did not finish this request. Ask again.";
    const { meta } = await env.DB.prepare("update vault_requests set status = 'failed', failure = ? where id = ? and status = 'pending' and decided_at = ?").bind(failure, r.id, r.decided_at).run();
    if (meta.changes) {
      await decisionCard(env, r, "failed", { reason: failure });
      await publish(env, r);
    }
    return { ...r, status: "failed", failure };
  }
  if (r && r.status === "pending" && !r.decided_at && r.expires_at <= Date.now()) {
    const { meta } = await env.DB.prepare("update vault_requests set status = 'expired', decided_at = ? where id = ? and status = 'pending' and decided_at is null").bind(Date.now(), r.id).run();
    if (meta.changes) {
      await decisionCard(env, r, "expired");
      await publish(env, r);
    }
    return { ...r, status: "expired" };
  }
  return r;
}

/** The expiry timer fired (src/runtime/timers.ts): the card says nobody answered. */
export async function expireVaultRequest(env: RuntimeEnv, requestId: string) {
  await current(env, await reqRow(env, requestId));
}

/** An item the agent named: its name, `personal:name` or `shared:name`, or its id. Only items the session may see. */
async function resolve(env: RuntimeEnv, s: Session, ref: unknown): Promise<ItemRow> {
  if (typeof ref !== "string" || !ref.trim()) throw new VaultError("invalid", "Name each item by its name (vault_list shows them).");
  const m = /^(personal|shared):(.+)$/.exec(ref.trim());
  const key = (m ? m[2]! : ref).trim();
  const { results } = await env.DB.prepare(`select ${COLUMNS} from vault_items where ${VISIBLE} and (name = ? or id = ?)`)
    .bind(s.org_id, (await personalOwner(env, s)) ?? "", key, key)
    .all<ItemRow>();
  const found = results.filter((r) => !m || scopeOf(r) === m[1]);
  if (!found.length) throw new VaultError("not_found", `There is no vault item ${ref}. vault_list shows the ones you can ask for.`);
  if (found.length > 1) throw new VaultError("invalid", `${key} is both a personal and a shared item: write personal:${key} or shared:${key}.`);
  return found[0]!;
}

async function noPending(env: RuntimeEnv, s: Session) {
  const waiting = await current(env, await env.DB.prepare("select * from vault_requests where session_id = ? and status = 'pending' limit 1").bind(s.id).first<ReqRow>());
  if (waiting?.status === "pending") throw new VaultError("conflict", `Your earlier vault request (${waiting.id}) is still waiting for the user. Wait for it with vault_wait before asking again.`);
}

async function ask(env: RuntimeEnv, s: Session, action: VaultAction, items: ReqItem[], reason: string | null, payload: SavePayload | UsePayload | null, hosts?: string[]): Promise<VaultResult> {
  await noPending(env, s);
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "insert into vault_requests (id, session_id, org_id, user_id, action, items, payload, reason, status, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    ).bind(id, s.id, s.org_id, starterOf(s), action, JSON.stringify(items), payload ? JSON.stringify(payload) : null, reason, now, now + VAULT_REQUEST_TTL_MS),
    env.DB.prepare("insert into runtime_timers (session_id, name, due_at) values (?, ?, ?) on conflict do update set due_at = excluded.due_at").bind(
      s.id,
      VAULT_EXPIRY_TIMER + id,
      now + VAULT_REQUEST_TTL_MS,
    ),
  ]);
  await sessionCard(env, s.id, [{ type: "vault_request", requestId: id, action, items: cardItems(items), ...(reason ? { reason } : {}), ...(hosts?.length ? { hosts } : {}) }], `vault|${id}|request`);
  await publish(env, { org_id: s.org_id, session_id: s.id });
  return { requestId: id, action, status: "pending", items: cardItems(items) };
}

const reqItem = (r: ItemRow): ReqItem => ({ id: r.id, name: r.name, title: r.title, kind: r.kind, scope: scopeOf(r) });
const reasonOf = (v: unknown, required: boolean) => (v === undefined && !required ? null : text(v, "reason", MAX_REASON));

/**
 * vault_use: {items, reason, hosts?}. The card names each item; Allow gives the session its references. A pi dork sends values itself
 * (secret_fetch), so its use also names where they may go: each item's own host (from its saved address) and the hosts it lists, all
 * on the card. The brain refuses any other host.
 */
async function askUse(env: RuntimeEnv, s: Session, args: Record<string, unknown>) {
  const names = args.items;
  if (!Array.isArray(names) || !names.length || names.length > MAX_VAULT_USE) throw new VaultError("invalid", `items must name 1 to ${MAX_VAULT_USE} vault items.`);
  const reason = reasonOf(args.reason, true);
  const rows = [...new Map((await Promise.all(names.map((n) => resolve(env, s, n)))).map((r) => [r.id, r])).values()];
  const refs = rows.flatMap((r) => vaultRefs({ name: r.name, kind: r.kind, fields: fieldsOf(r) }));
  if (new Set(refs).size !== refs.length) throw new VaultError("invalid", "Two of these items give the same reference: ask for them one at a time.");
  if (s.provider !== "pi") return ask(env, s, "use", rows.map(reqItem), reason, null);
  let extra: string[];
  try {
    extra = parseHosts(args.hosts);
  } catch (e) {
    throw new VaultError("invalid", (e as Error).message);
  }
  // Each as its site (secretSites.ts): the card names what the value may really reach.
  const hosts = Object.fromEntries(rows.map((r) => [r.id, sitesOf([hostOfUrl(r.url), ...extra].filter((h): h is string => !!h))]));
  const missing = rows.find((r) => !hosts[r.id]!.length);
  if (missing) throw new VaultError("invalid", `${missing.title} has no saved web address: name the hosts its values go to in hosts, e.g. ["api.example.com"].`);
  return ask(env, s, "use", rows.map(reqItem), reason, { hosts }, [...new Set(Object.values(hosts).flat())]);
}

/**
 * vault_save: {title, kind, scope?, name?, url?, fields: {key: input name}}: an item made from values this session already holds (from
 * input_request), named by their input names. A name already in that scope is replaced. Personal by default: the session starter's.
 */
async function askSave(env: RuntimeEnv, s: Session, args: Record<string, unknown>) {
  const title = text(args.title, "title", MAX_VAULT_TITLE);
  const kind = checkKind(args.kind);
  const scope = checkScope(args.scope, "personal");
  const url = checkUrl(args.url);
  const owner = scope === "personal" ? await personalOwner(env, s) : null;
  if (scope === "personal" && !owner) throw new VaultError("invalid", "This worker has no owner to keep a personal item for: save it as shared.");
  const name = args.name === undefined || args.name === null || args.name === "" ? null : args.name;
  if (name !== null && (typeof name !== "string" || !VAULT_NAME.test(name))) throw new VaultError("invalid", "name must be a lowercase letter, then lowercase letters, digits or _ (at most 32).");
  const map = args.fields;
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new VaultError("invalid", "fields must map each field key to the name of a value this worker holds (from input_request).");
  const entries = Object.entries(map as Record<string, unknown>);
  if (!entries.length || entries.length > MAX_VAULT_FIELDS) throw new VaultError("invalid", `fields must map 1 to ${MAX_VAULT_FIELDS} fields.`);
  const held = await heldSources(env, s);
  const fields = entries.map(([key, from]) => {
    if (!VAULT_FIELD_KEY.test(key)) throw new VaultError("invalid", `${key} is not a field key: a letter, then letters, digits or _.`);
    if (typeof from !== "string" || !INPUT_NAME.test(from)) throw new VaultError("invalid", `fields.${key} must name a value this worker holds, e.g. stripe_password.`);
    checkSource(from, held.get(from));
    const t = VAULT_TEMPLATES[kind].find((f) => f.key === key);
    return { key, label: t?.label ?? key, kind: t?.kind ?? ("secret" as const), from };
  });
  const existing = name
    ? await env.DB.prepare(`select ${COLUMNS} from vault_items where org_id = ? and owner_key = ? and name = ?`)
        .bind(s.org_id, owner ?? "", name)
        .first<ItemRow>()
    : null;
  const payload: SavePayload = { title, kind, scope, url, name, fields, existingId: existing?.id ?? null };
  // The card names what Allow changes: an existing item by its current title (not the agent's new one), and which value fills each field.
  const sources = fields.map((f) => ({ key: f.key, from: f.from }));
  const item: ReqItem = existing
    ? { id: existing.id, name: existing.name, title: existing.title, kind: existing.kind, scope, replaces: true, sources }
    : { name: name ?? vaultNameFrom(title), title, kind, scope, sources };
  return ask(env, s, "save", [item], null, payload);
}

async function askDelete(env: RuntimeEnv, s: Session, args: Record<string, unknown>) {
  const r = await resolve(env, s, args.item);
  return ask(env, s, "delete", [reqItem(r)], reasonOf(args.reason, true), null);
}

/** The agent waits for the answer: returns once it is settled, or after waitMs (at most 8 s) with pending. */
export async function waitVault(env: RuntimeEnv, s: Session, requestId: unknown, waitMs: unknown, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  if (typeof requestId !== "string") throw new VaultError("invalid", "requestId is required.");
  const budget = typeof waitMs === "number" && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), MAX_VAULT_WAIT_MS) : MAX_VAULT_WAIT_MS;
  const deadline = Date.now() + budget;
  for (;;) {
    const r = await current(env, await reqRow(env, requestId));
    if (!r || r.session_id !== s.id) throw new VaultError("not_found", "There is no such vault request for this worker.");
    if (r.status !== "pending" || Date.now() >= deadline) return resultOf(r);
    await sleep(500);
  }
}

/**
 * Who can use a value without reading it: Claude Code (its hooks), Codex and OpenCode (the bridge's secret_run tool) and a pi dork (its
 * brain's secret_fetch, brainTools.ts). Antigravity and Devin have neither.
 */
const VAULT_AGENTS = new Set(["claude", "codex", "opencode", "pi"]);

/** rpc vault (and a pi dork's brain): list, use, save, delete or wait. */
export async function vaultOp(env: RuntimeEnv, s: Session, args: Record<string, unknown>) {
  if (args.action === "list") return { items: await listVault(env, s.org_id, await personalOwner(env, s), null) };
  if (!VAULT_AGENTS.has(s.provider ?? "claude") && args.action === "use")
    throw new VaultError("invalid", "Vault items need Claude Code, Codex, OpenCode or a dork: only they can use a value without showing it.");
  if (args.action === "use") return askUse(env, s, args);
  if (args.action === "save") return askSave(env, s, args);
  if (args.action === "delete") return askDelete(env, s, args);
  if (args.action === "wait") return waitVault(env, s, args.requestId, args.waitMs);
  throw new VaultError("invalid", "unknown vault action");
}

// ---------------------------------------------------------------- the person (POST /api/dorks/:id/vault-requests/:requestId)

/** An allowed use: each item's fields become this session's secure inputs, under their references. */
async function performUse(env: RuntimeEnv, s: Session, r: ReqRow, items: ReqItem[]) {
  const rows = await Promise.all(items.map((i) => itemRow(env, s.org_id, i.id ?? "")));
  const allowedHosts = (JSON.parse(r.payload ?? "null") as UsePayload | null)?.hosts ?? null;
  const now = Date.now();
  const writes: D1PreparedStatement[] = [];
  const refs: string[] = [];
  for (const [i, row] of rows.entries()) {
    if (!row || (row.owner_id && (row.owner_id !== r.user_id || !(await orgRole(env.DB, s.org_id, row.owner_id))))) throw new VaultError("not_found", `${items[i]!.title} is no longer in the vault.`);
    const values = await open(env, row);
    for (const f of fieldsOf(row)) {
      const v = values[f.key];
      if (!v) continue;
      const ref = vaultRef(row.name, f.key, row.kind);
      if (!INPUT_NAME.test(ref)) continue;
      const enc = await sealInput(env, s.org_id, s.id, ref, v);
      // A pi dork's copy keeps the hosts the card showed for this item; anyone else's has none (it runs commands itself).
      const hosts = allowedHosts ? JSON.stringify(allowedHosts[row.id] ?? []) : null;
      writes.push(
        env.DB.prepare(
          "insert into runtime_input_values (session_id, name, request_id, value_enc, updated_at, hosts) values (?, ?, ?, ?, ?, ?) on conflict (session_id, name) do update set request_id = excluded.request_id, value_enc = excluded.value_enc, updated_at = excluded.updated_at, hosts = excluded.hosts",
        ).bind(s.id, ref, r.id, enc, now, hosts),
      );
      refs.push(ref);
    }
    writes.push(env.DB.prepare("update vault_items set last_used_at = ? where id = ?").bind(now, row.id));
  }
  await env.DB.batch(writes);
  return refs;
}

/** An allowed save: the values from the session's secure inputs, into a new item or the one it replaces. */
async function performSave(env: RuntimeEnv, s: Session, r: ReqRow, by: string) {
  const p = JSON.parse(r.payload ?? "null") as SavePayload | null;
  if (!p) throw new VaultError("invalid", "This request has nothing to save.");
  const { values: held } = await inputValues(env, s);
  // Checked again on Allow: a vault use may have replaced a value of the same name since the agent asked.
  const sources = await heldSources(env, s);
  for (const f of p.fields) if (held[f.from]) checkSource(f.from, sources.get(f.from));
  const values: Values = {};
  for (const f of p.fields) {
    const v = held[f.from];
    if (v) values[f.key] = v;
    else if (!f.optional) throw new VaultError("conflict", `This worker no longer holds ${f.from}.`);
  }
  const fields: VaultField[] = p.fields.map(({ from: _from, ...f }) => f);
  const owner = p.scope === "personal" ? r.user_id : null;
  if (p.existingId) {
    const row = await itemRow(env, s.org_id, p.existingId);
    if (!row || row.owner_id !== owner) throw new VaultError("not_found", `${p.title} is no longer in the vault.`);
    const enc = await seal(env, s.org_id, row, values);
    await env.DB.batch([
      env.DB.prepare("update vault_items set title = ?, kind = ?, url = ?, fields = ?, value_enc = ?, updated_by = ?, updated_at = ? where id = ?").bind(
        p.title,
        p.kind,
        p.url,
        JSON.stringify(fields),
        enc,
        by,
        Date.now(),
        row.id,
      ),
      ...revokeCopies(env, s.org_id, [row]),
    ]);
  } else await insertItem(env, s.org_id, { owner, name: p.name ?? undefined, title: p.title, kind: p.kind, url: p.url, fields, values, by });
  await publishVault(env, s.org_id);
}

/**
 * The answer on the card: {allow: true | false}. Every request is asked: nothing is allowed for later. The session's starter or an
 * org owner or admin answers; a request naming a personal item only that item's owner; saving over or deleting a shared item only
 * who may change it (canEditItem).
 */
export async function decideVault(env: RuntimeEnv, s: Session, requestId: string, allow: unknown, userId: string) {
  if (typeof allow !== "boolean") throw new VaultError("invalid", "allow must be true or false");
  const r = await current(env, await reqRow(env, requestId));
  if (!r || r.session_id !== s.id) throw new VaultError("not_found", "This request no longer exists.");
  if (r.status === "expired") throw new VaultError("conflict", "This request expired.");
  if (r.status !== "pending" || r.decided_at) throw new VaultError("conflict", "This request was already answered.");
  const items = JSON.parse(r.items) as ReqItem[];
  if (!(await canAnswerInput(env, s, userId))) throw new VaultError("forbidden", "Only who started this worker, or an owner or admin of the team, can answer.");
  if (items.some((i) => i.scope === "personal") && r.user_id !== userId) throw new VaultError("forbidden", "Only the owner of these personal vault items can answer.");
  if (allow && r.action !== "use") {
    const role = await workspaceRole(env, s.org_id, userId);
    for (const i of items) {
      const row = i.id ? await itemRow(env, s.org_id, i.id) : null;
      if (row && !canEditItem(row, userId, role)) throw new VaultError("forbidden", `Only who added ${row.title}, or an owner or admin of the team, can change it.`);
    }
  }
  const now = Date.now();
  // Claim it. A Deny is final at once; an Allow stays `pending` (claimed) while it runs, so a waiting agent never sees
  // `allowed` before the values or the change exist. The final status and refs are written together below.
  const { meta } = await env.DB.prepare("update vault_requests set status = ?, decided_at = ?, decided_by = ? where id = ? and status = 'pending' and decided_at is null and expires_at > ?")
    .bind(allow ? "pending" : "denied", now, userId, r.id, now)
    .run();
  if (meta.changes !== 1) throw new VaultError("conflict", "This request was already answered or expired.");
  const finish = (status: "allowed" | "failed", extra: { refs?: string[]; failure?: string }) =>
    env.DB.prepare("update vault_requests set status = ?, refs = ?, failure = ? where id = ?")
      .bind(status, extra.refs?.length ? JSON.stringify(extra.refs) : null, extra.failure ?? null, r.id)
      .run();
  if (!allow) {
    await decisionCard(env, r, "denied");
    await publish(env, r);
    return { status: "denied" as const };
  }
  try {
    const refs = r.action === "use" ? await performUse(env, s, r, items) : [];
    if (r.action === "save") await performSave(env, s, r, userId);
    if (r.action === "delete") {
      const row = await itemRow(env, s.org_id, items[0]?.id ?? "");
      if (row) await env.DB.batch([env.DB.prepare("delete from vault_items where id = ? and org_id = ?").bind(row.id, s.org_id), ...revokeCopies(env, s.org_id, [row])]);
    }
    if (r.action === "delete") await publishVault(env, s.org_id);
    await finish("allowed", { refs });
    await decisionCard(env, r, "allowed", refs.length ? { refs } : {});
    await publish(env, r);
    return { status: "allowed" as const, ...(refs.length ? { refs } : {}) };
  } catch (e) {
    if (!(e instanceof VaultError) && !(e instanceof SecretsUnavailable)) {
      // Never leave a claimed request pending forever: the agent's wait would never end.
      await finish("failed", { failure: "Something went wrong. Try again." });
      await decisionCard(env, r, "failed", { reason: "Something went wrong. Try again." });
      await publish(env, r);
      throw e;
    }
    const failure = e instanceof SecretsUnavailable ? "The vault is not available right now. Try again later." : e.message;
    await finish("failed", { failure });
    await decisionCard(env, r, "failed", { reason: failure });
    await publish(env, r);
    return { status: "failed" as const, reason: failure };
  }
}

/** A member left the team (src/teams.ts afterRemoveMember): their personal items go, with every session copy of them. */
export async function deleteMemberVault(env: Pick<RuntimeEnv, "DB">, orgId: string, userId: string) {
  const { results } = await env.DB.prepare("select id, name, kind, fields from vault_items where org_id = ? and owner_id = ?")
    .bind(orgId, userId)
    .all<Pick<ItemRow, "id" | "name" | "kind" | "fields">>();
  if (!results.length) return;
  await env.DB.batch([...revokeCopies(env as RuntimeEnv, orgId, results), env.DB.prepare("delete from vault_items where org_id = ? and owner_id = ?").bind(orgId, userId)]);
}

/** A deleted session's requests (the destroy job). Its values went with its secure inputs. */
export async function deleteSessionVaultRequests(env: RuntimeEnv, sessionId: string) {
  await env.DB.prepare("delete from vault_requests where session_id = ?").bind(sessionId).run();
}
