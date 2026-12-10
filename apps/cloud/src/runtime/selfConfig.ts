// A dork configures itself from chat (docs/self-config.md; the bridge op `self` from the self_* MCP tools). It renames itself, picks a
// new face or colour and keeps the owner's standing instructions at once: those touch only itself. A change that costs money (its model
// or effort), touches credentials or reaches other dorks (the team's skills and MCP servers) asks first: the chat shows an approval card
// (Allow once / Always allow / Deny, the approval primitive of docs/research/dork-architecture-2026.md), answered through
// POST /v1/orgs/:org/api/dorks/:id/approvals/:requestId (src/runtime/appRoutes.ts). The answer reaches the dork as its next turn (a
// notify command), as a merge request's does. Always allow keeps a rule for this dork and kind, so it is not asked again. Every change,
// applied or asked, is a row of runtime_self_changes: the dork's Details lists them.
import {
  APPROVAL_RULES,
  approvalDecision,
  claudeModelChoices,
  colourIndex,
  FACE_GLASSES,
  faceCode,
  faceTraits,
  MAX_DORK_NAME,
  MAX_INSTRUCTIONS,
  modelLabel,
  NOTIFY_TAG,
  PALETTE_NAMES,
  seedWithFace,
  type AgentModelChoice,
  type ApprovalKind,
  type ApprovalStatus,
  type FaceMood,
  type FaceWish,
  type SelfChange,
  type SelfChangeKind,
} from "@dorks/shared";
import { can, workspaceRole } from "../teams";
import { applyModelChoice, modelChoiceFor, reconfigure, type DorkRow } from "./api";
import { sessionCard } from "./chatCards";
import { CodexError } from "./codexAuth.ts";
import { MCP_NAME } from "./core";
import type { RuntimeEnv } from "./env";
import { dispatch, getSession, publishChange, type SessionRow } from "./lifecycle";
import { deleteMcpServer, listMcpServers, McpInvalid, putMcpServer, redactUrl } from "./mcp";
import { openOrg, sealOrg } from "./secrets";
import { ChoiceError } from "./sessionChoices";
import { deleteSkill, installSkills, listSkills, resolveSkills, SkillError } from "./skills";

const MAX_REASON = 300;
const SHOWN_CHANGES = 20;
const RESTING_MOODS: FaceMood[] = ["happy", "delighted", "calm", "focused", "surprised"];

type Status = ApprovalStatus | "applied";
type ChangeRow = {
  id: string;
  session_id: string;
  org_id: string;
  kind: SelfChangeKind;
  summary: string;
  detail: string | null;
  reason: string | null;
  payload: string | null;
  payload_enc: string | null;
  status: Status;
  error: string | null;
  created_at: number;
};

export class SelfConfigError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  constructor(
    readonly code: "invalid" | "forbidden" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.status = { invalid: 400, forbidden: 403, not_found: 404, conflict: 409 }[code] as SelfConfigError["status"];
  }
}
const invalid = (m: string): never => {
  throw new SelfConfigError("invalid", m);
};

const text = (v: unknown, what: string, max: number, { empty = false } = {}): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") return invalid(`${what} must be text`);
  const t = v.trim();
  if (!t && !empty) return invalid(`${what} is empty`);
  if (t.length > max) return invalid(`${what} is at most ${max} characters`);
  return t;
};

async function dorkRow(env: RuntimeEnv, s: SessionRow): Promise<DorkRow> {
  const row = (await getSession(env, s.id)) as DorkRow | null;
  if (!row || row.deleting) throw new SelfConfigError("not_found", "This dork no longer exists.");
  if (row.archived) throw new SelfConfigError("conflict", "This dork is archived.");
  return row;
}

const modelName = (row: DorkRow, model: string | null) => {
  if (!model) return "the default model";
  const choices: AgentModelChoice[] = row.provider === "claude" ? claudeModelChoices(parse<AgentModelChoice[]>(row.model_choices)) : (parse<AgentModelChoice[]>(row.model_choices) ?? []);
  const c = choices.find((x) => x.model === model || x.resolved === model);
  return c ? modelLabel(c) : model;
};
function parse<T>(s: string | null | undefined): T | undefined {
  if (!s) return undefined;
  try {
    return JSON.parse(s) as T;
  } catch {
    return undefined;
  }
}

async function record(env: RuntimeEnv, s: SessionRow, kind: SelfChangeKind, status: Status, summary: string, extra: { detail?: string; reason?: string; payload?: unknown; sealed?: unknown } = {}) {
  const id = crypto.randomUUID();
  const payloadEnc = extra.sealed === undefined ? null : await sealOrg(env, s.org_id, `self-change|${id}`, JSON.stringify(extra.sealed));
  await env.DB.prepare("insert into runtime_self_changes (id, session_id, org_id, kind, summary, detail, reason, payload, payload_enc, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, s.id, s.org_id, kind, summary, extra.detail ?? null, extra.reason ?? null, extra.payload === undefined ? null : JSON.stringify(extra.payload), payloadEnc, status, Date.now())
    .run();
  return id;
}

const allowedAlways = async (env: RuntimeEnv, sessionId: string, kind: ApprovalKind) =>
  !!(await env.DB.prepare("select 1 from runtime_self_rules where session_id = ? and kind = ?").bind(sessionId, kind).first());

/** The answer, as the dork's next turn (held while a turn runs, released at its end), as mergeRequests.ts tells it. */
async function tell(env: RuntimeEnv, sessionId: string, body: string) {
  const cid = `approval-${crypto.randomUUID().replaceAll("-", "")}`;
  const text = `<${NOTIFY_TAG} source="approval">${body}</${NOTIFY_TAG}>`;
  try {
    await dispatch(env, sessionId, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text, kinds: [], prs: [] }), by: "approval" } });
  } catch (e) {
    console.error("self: could not tell the dork", e instanceof Error ? e.message : e);
  }
}

const decisionCard = (env: RuntimeEnv, r: Pick<ChangeRow, "id" | "session_id">, status: Exclude<ApprovalStatus, "pending">, reason?: string) =>
  sessionCard(env, r.session_id, [{ type: "approval_decision", requestId: r.id, status, ...(reason ? { reason } : {}) }], `approval|${r.id}|${status}`);

/**
 * Asks the owner on an approval card, or applies it now when they chose Always allow for this kind before. A newer ask of the same kind
 * replaces one still waiting.
 */
async function ask(
  env: RuntimeEnv,
  s: SessionRow,
  kind: ApprovalKind,
  summary: string,
  extra: { detail?: string; reason?: string; payload: unknown; sealed?: unknown },
): Promise<{ status: "pending" | "always" | "failed"; requestId: string; summary: string; result?: string; error?: string }> {
  if (await allowedAlways(env, s.id, kind)) {
    const id = await record(env, s, kind, "always", summary, extra);
    const row = (await changeRow(env, id))!;
    try {
      const result = await apply(env, s, row, null);
      await publishChange(env, s.org_id, s.id);
      return { status: "always", requestId: id, summary, result };
    } catch (e) {
      const error = failure(e);
      await env.DB.prepare("update runtime_self_changes set status = 'failed', error = ? where id = ?").bind(error, id).run();
      await publishChange(env, s.org_id, s.id);
      return { status: "failed", requestId: id, summary, error };
    }
  }
  const { results: old } = await env.DB.prepare("select id, session_id from runtime_self_changes where session_id = ? and kind = ? and status = 'pending'").bind(s.id, kind).all<ChangeRow>();
  for (const o of old) {
    await env.DB.prepare("update runtime_self_changes set status = 'replaced', decided_at = ? where id = ? and status = 'pending'").bind(Date.now(), o.id).run();
    await decisionCard(env, o, "replaced");
  }
  const id = await record(env, s, kind, "pending", summary, extra);
  await sessionCard(
    env,
    s.id,
    [{ type: "approval_request", requestId: id, kind, title: summary, ...(extra.detail ? { detail: extra.detail } : {}), ...(extra.reason ? { reason: extra.reason } : {}) }],
    `approval|${id}|request`,
  );
  await publishChange(env, s.org_id, s.id);
  return { status: "pending", requestId: id, summary };
}

const changeRow = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from runtime_self_changes where id = ?").bind(id).first<ChangeRow>();

const failure = (e: unknown) => {
  if (e instanceof SkillError || e instanceof McpInvalid || e instanceof SelfConfigError || e instanceof ChoiceError || e instanceof CodexError) return e.message;
  console.error("self: applying a change failed", e instanceof Error ? e.message : e);
  return "Something went wrong while applying it.";
};

/** Applies an allowed change. Returns one line on what happened, for the dork. */
async function apply(env: RuntimeEnv, s: SessionRow, r: ChangeRow, userId: string | null): Promise<string> {
  const p = parse<Record<string, unknown>>(r.payload) ?? {};
  if (r.kind === "model") {
    const row = await dorkRow(env, s);
    const next = { model: (p.model as string | null) ?? null, effort: (p.effort as string | null) ?? null, fast: Number(p.fast ?? 0) };
    await applyModelChoice(env, row, next);
    return `You run on ${modelName(row, next.model)}${next.effort ? ` at ${next.effort} effort` : ""} from your next turn (you restart on it when this turn ends).`;
  }
  if (r.kind === "skill") {
    if (p.op === "remove") {
      await deleteSkill(env, s.org_id, String(p.name));
      return `The team's skill ${String(p.name)} is removed.`;
    }
    const { installed } = await installSkills(env, s.org_id, { source: p.source, skills: p.skills });
    return `Installed ${installed.join(", ")} for the team; every dork gets it at its next start (yours reloads by itself).`;
  }
  if (r.kind === "connection") {
    if (p.op === "remove") {
      await deleteMcpServer(env, s.org_id, String(p.name));
      return `The MCP server ${String(p.name)} is removed; dorks drop it when they next restart.`;
    }
    const secret = r.payload_enc
      ? (JSON.parse(await openOrg(env, s.org_id, `self-change|${r.id}`, r.payload_enc)) as { headers?: Record<string, string>; env?: Record<string, string>; url?: string })
      : {};
    const { oauth } = await putMcpServer(
      env,
      s.org_id,
      String(p.name),
      { transport: p.transport, url: secret.url ?? p.url, command: p.command, args: p.args, headers: secret.headers, env: secret.env },
      userId,
    );
    // The sealed values are in the server's own envelope now: none stay with the request.
    await env.DB.prepare("update runtime_self_changes set payload_enc = null where id = ?").bind(r.id).run();
    return oauth === "signed_out"
      ? `Added the MCP server ${String(p.name)}. It needs a sign-in: ask the owner to sign in to it in Settings › Customize, then it works for every dork.`
      : `Added the MCP server ${String(p.name)} for the team; you get its tools when you restart after this turn.`;
  }
  return "Done.";
}

// ---------------------------------------------------------------- the dork's own calls

/** What the dork sees of itself (self_get). */
async function view(env: RuntimeEnv, s: SessionRow) {
  const row = await dorkRow(env, s);
  const seed = row.face_seed ?? row.id;
  const t = faceTraits(seed);
  const offered = parse<AgentModelChoice[]>(row.model_choices) ?? [];
  const choices = row.provider === "claude" ? claudeModelChoices(offered).filter((c) => c.model !== "default") : offered;
  const [skills, servers, rules] = await Promise.all([
    listSkills(env, s.org_id).catch(() => []),
    listMcpServers(env, s.org_id).catch(() => []),
    env.DB.prepare("select kind from runtime_self_rules where session_id = ?").bind(s.id).all<{ kind: ApprovalKind }>(),
  ]);
  return {
    name: row.name_from ? null : row.title,
    face: { code: faceCode(t), colour: PALETTE_NAMES[t.palette], glasses: t.glasses, mood: t.mood },
    colours: PALETTE_NAMES,
    provider: row.provider,
    model: row.model ?? null,
    modelName: modelName(row, row.model ?? row.agent_model ?? null),
    effort: row.effort ?? row.agent_effort ?? null,
    modelChoices: choices.map((c) => ({ model: c.model, name: modelLabel(c), efforts: c.efforts })),
    instructions: row.instructions ?? null,
    skills: skills.map((k) => ({ name: k.name, description: k.description })),
    connections: servers.map((m) => ({ name: m.name, transport: m.transport, url: m.url, command: m.command, oauth: m.oauth })),
    alwaysAllowed: rules.results.map((r) => ({ kind: r.kind, rule: APPROVAL_RULES[r.kind] })),
    changes: await selfChanges(env, s.id),
  };
}

/** self_update: what applies at once, and the model or effort behind a card. */
async function update(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>) {
  const row = await dorkRow(env, s);
  const reason = text(a.reason, "reason", MAX_REASON);
  const name = text(a.name, "name", MAX_DORK_NAME);
  const instructions = text(a.instructions, "instructions", MAX_INSTRUCTIONS, { empty: true });
  // The face: a colour, glasses or a resting mood asked for, or just a new one.
  const wish: FaceWish = {};
  const colour = text(a.colour, "colour", 20);
  if (colour !== undefined) {
    const i = colourIndex(colour);
    if (i === undefined) invalid(`${colour} is not one of the colours: ${PALETTE_NAMES.join(", ")}`);
    wish.palette = i;
  }
  if (a.glasses !== undefined) {
    if (!FACE_GLASSES.includes(a.glasses as (typeof FACE_GLASSES)[number])) invalid(`glasses is one of ${FACE_GLASSES.join(", ")}`);
    wish.glasses = a.glasses as FaceWish["glasses"];
  }
  if (a.mood !== undefined) {
    if (!RESTING_MOODS.includes(a.mood as FaceMood)) invalid(`mood is one of ${RESTING_MOODS.join(", ")}`);
    wish.mood = a.mood as FaceMood;
  }
  const newFace = a.newFace === true || Object.keys(wish).length > 0;
  const wantsModel = (a.model !== undefined && a.model !== null) || (a.effort !== undefined && a.effort !== null);
  if (name === undefined && instructions === undefined && !newFace && !wantsModel) invalid("Name at least one thing to change: name, colour, glasses, mood, newFace, instructions, model or effort.");

  // Checked before anything is applied, so a bad model changes nothing.
  let next: { model: string | null; effort: string | null; fast: number } | undefined;
  if (wantsModel) {
    const model = a.model === undefined || a.model === null ? row.model : a.model;
    try {
      next = await modelChoiceFor(env, row, { model, effort: a.effort ?? undefined });
    } catch (e) {
      if (e instanceof ChoiceError || e instanceof CodexError) invalid(e.message);
      throw e;
    }
    if (next.model === row.model && next.effort === row.effort && next.fast === (row.fast ?? 0)) next = undefined;
  }
  let seed: string | undefined;
  if (newFace) {
    seed = seedWithFace(row.id, wish, row.face_seed ?? row.id);
    if (!seed) invalid("No face has all of those traits; ask for fewer.");
  }

  const applied: string[] = [];
  const set: Record<string, string | number | null> = {};
  if (name !== undefined && name !== row.title) {
    set.title = name;
    set.name_from = null;
    applied.push(`Your name is ${name}.`);
    await record(env, s, "name", "applied", `Renamed to ${name}`, { detail: `Was ${row.title}`, reason });
  }
  if (seed) {
    const t = faceTraits(seed);
    set.face_seed = seed;
    applied.push(`Your face is ${faceCode(t)}: ${PALETTE_NAMES[t.palette]}, ${t.glasses === "none" ? "no glasses" : `${t.glasses} glasses`}, ${t.mood}.`);
    await record(env, s, "face", "applied", `New face: ${PALETTE_NAMES[t.palette]}${t.glasses === "none" ? "" : `, ${t.glasses} glasses`}`, { reason });
  }
  if (instructions !== undefined && instructions !== (row.instructions ?? "")) {
    set.instructions = instructions || null;
    applied.push(instructions ? "Your standing instructions are saved: they are part of your guidance from your next turn." : "Your standing instructions are cleared.");
    await record(env, s, "instructions", "applied", instructions ? "Updated its standing instructions" : "Cleared its standing instructions", { detail: instructions || undefined, reason });
  }
  if (Object.keys(set).length) {
    // The name and instructions reach the agent's guidance through configure; a face alone needs no restart.
    if ("title" in set || "instructions" in set) await reconfigure(env, row, set);
    else {
      await env.DB.prepare("update runtime_sessions set face_seed = ?, version = version + 1 where id = ?").bind(set.face_seed, row.id).run();
      await publishChange(env, s.org_id, s.id);
    }
  }
  let model: Awaited<ReturnType<typeof ask>> | undefined;
  if (next) {
    const from = `${modelName(row, row.model ?? row.agent_model ?? null)}${row.effort ? ` (${row.effort})` : ""}`;
    const to = `${modelName(row, next.model)}${next.effort ? ` (${next.effort} effort)` : ""}`;
    model = await ask(env, s, "model", `Switch to ${to}`, { detail: `From ${from}. A model change can change what this dork costs to run.`, reason, payload: next });
  }
  return { applied, ...(model ? { model } : {}), ...(wantsModel && !next ? { modelUnchanged: modelName(row, row.model ?? row.agent_model ?? null) } : {}) };
}

/** self_skill: install or remove one of the team's skills; always asked (every dork gets them). */
async function skill(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>) {
  await dorkRow(env, s);
  const reason = text(a.reason, "reason", MAX_REASON);
  if (a.op === "remove") {
    const name = text(a.name, "name", 64) ?? invalid("name the skill to remove");
    if (!(await listSkills(env, s.org_id)).some((k) => k.name === name)) throw new SelfConfigError("not_found", `The team has no skill named ${name}.`);
    return ask(env, s, "skill", `Remove the skill ${name}`, { detail: "Every dork of the team loses it.", reason, payload: { op: "remove", name } });
  }
  if (a.op !== "add") invalid('op is "add" or "remove"');
  const source = text(a.source, "source", 500) ?? invalid("source is a GitHub repository (owner/name or its URL) or an `npx skills add` command");
  const r = await resolveSkills(env, s.org_id, source);
  const asked = Array.isArray(a.skills) ? a.skills.filter((x): x is string => typeof x === "string") : [];
  const found = r.skills.map((k) => k.name);
  const missing = asked.filter((n) => !found.includes(n));
  if (missing.length) invalid(`${r.repo} has no skill ${missing.join(", ")}. It has: ${found.join(", ") || "none"}.`);
  const pick = asked.length ? asked : r.requested;
  if (!pick.length) invalid(`${r.repo} has several skills; name the ones to install in skills: ${found.join(", ")}.`);
  return ask(env, s, "skill", `Install ${pick.join(", ")} from ${r.repo}`, {
    detail: "A skill is instructions and files every dork of the team gets.",
    reason,
    payload: { op: "add", source, skills: pick },
  });
}

const stringMap = (v: unknown, what: string): Record<string, string> | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v) || Object.values(v as object).some((x) => typeof x !== "string")) return invalid(`${what} must map names to text values`);
  return v as Record<string, string>;
};

/** self_connection: add or remove one of the team's MCP servers; always asked (they hold keys, and every dork gets them). */
async function connection(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>) {
  await dorkRow(env, s);
  const reason = text(a.reason, "reason", MAX_REASON);
  const name = text(a.name, "name", 32) ?? invalid("name the server, e.g. linear");
  if (!MCP_NAME.test(name)) invalid("a server name is lowercase letters, digits, - and _, starting with a letter (at most 32)");
  const servers = await listMcpServers(env, s.org_id);
  if (a.op === "remove") {
    if (!servers.some((m) => m.name === name)) throw new SelfConfigError("not_found", `The team has no MCP server named ${name}.`);
    return ask(env, s, "connection", `Remove the MCP server ${name}`, { detail: "Every dork of the team loses its tools.", reason, payload: { op: "remove", name } });
  }
  if (a.op !== "add") invalid('op is "add" or "remove"');
  const url = text(a.url, "url", 2048);
  const command = text(a.command, "command", 512);
  if (!url === !command) invalid("give either url (a remote server) or command (one the box runs)");
  if (url && !/^https?:\/\//.test(url)) invalid("url must be http or https");
  const args = a.args === undefined ? [] : Array.isArray(a.args) && a.args.every((x) => typeof x === "string") ? (a.args as string[]) : invalid("args must be a list of strings");
  const headers = stringMap(a.headers, "headers");
  const envVars = stringMap(a.env, "env");
  const secretNames = [...Object.keys(headers ?? {}), ...Object.keys(envVars ?? {})];
  // A URL may carry a credential (userinfo, a query token): the record keeps it redacted, as Customize does, and the whole URL is sealed.
  const shownUrl = url ? redactUrl(url, new URL(url)) : null;
  const sealUrl = url !== null && url !== undefined && shownUrl !== url;
  const replacing = servers.some((m) => m.name === name);
  const where = url ? new URL(url).host : `${command}${args.length ? ` ${args.join(" ")}` : ""}`.slice(0, 120);
  return ask(env, s, "connection", `${replacing ? "Replace" : "Add"} the MCP server ${name} (${where})`, {
    detail: `Every dork of the team gets its tools.${secretNames.length ? ` With ${secretNames.join(", ")} (values hidden).` : ""}`,
    reason,
    payload: { op: "add", name, transport: url ? "http" : "stdio", ...(url ? { url: shownUrl } : { command, args }) },
    ...(secretNames.length || sealUrl ? { sealed: { headers, env: envVars, ...(sealUrl ? { url } : {}) } } : {}),
  });
}

/** rpc self {action}: the dork's self_* tools. */
export async function selfOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>) {
  const a = (args.args && typeof args.args === "object" ? args.args : args) as Record<string, unknown>;
  switch (args.action) {
    case "get":
      return view(env, s);
    case "update":
      return update(env, s, a);
    case "skill":
      return skill(env, s, a);
    case "connection":
      return connection(env, s, a);
    default:
      return invalid("unknown self action");
  }
}

// ---------------------------------------------------------------- the owner's answer

/** A member answers an approval card. The team's skills and servers need an owner or admin, as Customize does. */
export async function decideSelfChange(env: RuntimeEnv, s: SessionRow, requestId: string, decision: unknown, userId: string) {
  const d = approvalDecision.safeParse(decision);
  if (!d.success) invalid('decision is "once", "always" or "deny"');
  const r = await changeRow(env, requestId);
  if (!r || r.session_id !== s.id) throw new SelfConfigError("not_found", "This request no longer exists.");
  if (r.status !== "pending") throw new SelfConfigError("conflict", "This request was already answered.");
  if (r.kind === "skill" || r.kind === "connection") {
    const role = await workspaceRole(env, s.org_id, userId);
    if (!can(role, { server: ["manage"] })) throw new SelfConfigError("forbidden", "Only an owner or admin of this team can change its skills and MCP servers.");
  }
  const status = d.data === "deny" ? "denied" : d.data === "always" ? "always" : "allowed";
  const { meta } = await env.DB.prepare("update runtime_self_changes set status = ?, decided_at = ?, decided_by = ? where id = ? and status = 'pending'").bind(status, Date.now(), userId, r.id).run();
  if (meta.changes !== 1) throw new SelfConfigError("conflict", "This request was already answered.");
  if (status === "denied") {
    await decisionCard(env, r, "denied");
    await publishChange(env, s.org_id, s.id);
    await tell(env, s.id, `The user denied your request: ${r.summary}. Leave it as it is, and don't ask again unless they bring it up.`);
    return { status };
  }
  if (status === "always") {
    await env.DB.prepare("insert into runtime_self_rules (session_id, kind, created_by, created_at) values (?, ?, ?, ?) on conflict (session_id, kind) do nothing")
      .bind(s.id, r.kind, userId, Date.now())
      .run();
  }
  try {
    const result = await apply(env, s, r, userId);
    await decisionCard(env, r, status);
    await publishChange(env, s.org_id, s.id);
    const rule = status === "always" ? ` They chose Always allow: from now on you may ${APPROVAL_RULES[r.kind as ApprovalKind].toLowerCase()} without asking.` : "";
    await tell(env, s.id, `The user allowed: ${r.summary}. ${result}${rule} Tell them in a few words that it is done.`);
    return { status };
  } catch (e) {
    const error = failure(e);
    await env.DB.prepare("update runtime_self_changes set status = 'failed', error = ? where id = ?").bind(error, r.id).run();
    await decisionCard(env, r, "failed", error);
    await publishChange(env, s.org_id, s.id);
    await tell(env, s.id, `The user allowed "${r.summary}", but it failed: ${error} Fix what that names and ask again, or tell the user.`);
    return { status: "failed" as const, reason: error };
  }
}

/** The dork's latest changes, newest first, for its Details and self_get. */
export async function selfChanges(env: RuntimeEnv, sessionId: string): Promise<SelfChange[]> {
  const { results } = await env.DB.prepare("select id, kind, summary, status, created_at from runtime_self_changes where session_id = ? order by created_at desc limit ?")
    .bind(sessionId, SHOWN_CHANGES)
    .all<Pick<ChangeRow, "id" | "kind" | "summary" | "status" | "created_at">>()
    .catch(() => ({ results: [] as Pick<ChangeRow, "id" | "kind" | "summary" | "status" | "created_at">[] }));
  return results.map((r) => ({ id: r.id, kind: r.kind, summary: r.summary, status: r.status, at: r.created_at }));
}

/** A deleted session's changes and rules (the destroy job). */
export async function deleteSessionSelfChanges(env: RuntimeEnv, sessionId: string) {
  await env.DB.batch([env.DB.prepare("delete from runtime_self_changes where session_id = ?").bind(sessionId), env.DB.prepare("delete from runtime_self_rules where session_id = ?").bind(sessionId)]);
}
