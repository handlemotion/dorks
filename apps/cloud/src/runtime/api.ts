// The session API for cloud orgs (docs/org-runtime.md, phase 5): apps/server's UI API paths under the org, so @dorks/client's
// REST calls work against the Worker unchanged: /v1/orgs/:orgId/api/dorks*. Every member may use sessions (create, message,
// interrupt, archive, delete), as on a team server (docs/cloud.md, "Roles"). Live updates and transcripts come from s2: the org
// feed (src/realtime, live token) says what changed, a session's events stream holds what happened.
import {
  claudeModelError,
  DEFAULT_CLAUDE_MODEL,
  isMacStage,
  MACHINE_TYPES,
  MAX_DORKS,
  parseDorkLocation,
  parseMessageContext,
  questionNotification,
  questionSubmission,
  type MachineType,
  type MessageContext,
} from "@dorks/shared";
import { machineView, resizingOf } from "./resize";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { personalOwner } from "../github/member";
import { realtimeFromEnv } from "../realtime/index.ts";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import { AGY_SLUG, antigravityModels } from "./antigravity";
import { codexModels } from "./codex";
import { codexChoice, CodexError } from "./codexAuth.ts";
import { credentialOrg } from "./agentAccounts";

/** What the bridge runs when no Codex model is named (handlemotion/dorks services/models.ts CODEX_DEFAULT_MODEL). */
const CODEX_DEFAULT_MODEL = "gpt-6-sol";
import { runtimeEngine, SessionRefused } from "./engine";
import { piBrainOn } from "./brainRef";
import type { RuntimeEnv } from "./env";
import { deleteSession, dispatch, getSession, messageCommand, nextQueued, publishChange, sendCommands, type Queued, type SessionRow } from "./lifecycle";
import { laps, type Laps } from "./serverTiming";
import { ChoiceError, claudeChoice, type AgentModelChoice } from "./sessionChoices";
import { EVENTS_READ_TIMEOUT_MS, listEvents } from "./events";
import { addComment, changeComment, CommentError, deleteComment, listComments, replyComment } from "./comments";
import { bridgeCall, FilesError, readWorkspaceFile, searchFiles, workingChanges, workspaceRoots, workspaceTree, writeWorkspaceFile } from "./files";
import { getArtifact, listArtifacts } from "./brainArtifacts";
import { claimImages, ImageError, keepIcon, MAX_UPLOAD_BYTES, sharedImages, uploadImage, type SharedImage } from "./chatImages";
import { linkCard, LinkError } from "./linkCards";
import { searchMessages } from "./messageSearch";
import { previewsOf, type Preview } from "./previews";
import { primaryDorkId, promotePrimaryAfterRemoval, roomForDork, setPrimaryDork } from "./primaryDork";
import { ensureBaseDork, isLastDork, LAST_DORK } from "./baseDork";
import { mintDebugId } from "./debugging";
import { prFields, type SubRow } from "./prState";
import { sessionSubscriptions, subscriptionsBySession } from "./prStore";
import { connectedMac } from "./local";
import { shownState, startFailure } from "./startFailure";
import { DesktopError, desktopUrl } from "./desktop";
import { selfChanges } from "./selfConfig";
import { SwitchError, switchRuntime } from "./agentSwitch";
import { setViewing } from "./push";
import { clearHeldReports, heldDigest, heldReports } from "./crew";
import { waitUntil } from "cloudflare:workers";

type ApiEnv = AppEnv & { Variables: { role: string; /** When the request reached the API, before its session and membership were read. */ startedAt: number } };
export const sessionApi = new Hono<ApiEnv>();
const renv = (c: Context<ApiEnv>) => c.env as RuntimeEnv;

export const MAX_MESSAGE_BYTES = 64 * 1024;
const LIST_LIMIT = 200;
/** A session's row as the session API reads it. */
export type DorkRow = Row;

type Row = SessionRow & {
  name_from?: string | null;
  // Migration 0062: the owner's standing instructions for this dork (src/runtime/selfConfig.ts).
  instructions?: string | null;
  repo: string | null;
  branch: string | null;
  model: string | null;
  effort: string | null;
  build_id: string | null;
  mode: string;
  provider: string;
  created_by: string | null;
  created_by_name: string | null;
  // Migrations 0008 and 0027: what the agent reported (JSON lists), Claude's fast mode.
  agent_model?: string | null;
  agent_effort?: string | null;
  model_choices?: string | null;
  codex_model_choices?: string | null;
  agent_commands?: string | null;
  fast?: number;
  // Migration 0044: 'local' runs on its starter's Mac (src/runtime/macBox.ts); 'mac' on a Namespace macOS VM (src/runtime/macRuntime.ts).
  location?: string;
  // Migration 0070: a Mac worker's VM on its way up.
  box_stage?: string | null;
  // Migration 0055: the nerd that started it (src/runtime/crew.ts).
  parent_id?: string | null;
  face_seed?: string | null;
  // Migration 0056: a worker's status_set (src/runtime/crew.ts).
  status_note?: string | null;
  roster_role?: string | null;
  // Migration 0072: the provider the guide preferred for its task but that was not connected (src/runtime/roster.ts).
  roster_prefers?: string | null;
  needs_you?: string | null;
  // Migration 0079: a move to another runtime (src/runtime/agentSwitch.ts): its handoff, and that it waits for the next message.
  handoff?: string | null;
  switch_pending?: number;
};

const list = <T>(s: string | null | undefined): T[] | undefined => {
  if (!s) return undefined;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? (v as T[]) : undefined;
  } catch {
    return undefined;
  }
};
/** The agent finished a turn no member has read yet (apps/server's isUnread). */
const isUnread = (r: Row) => r.replied_at != null && r.replied_at > (r.read_at ?? 0);
/** States with a turn running or about to run: a queued message waits for its end (apps/server's BUSY). */
const BUSY = new Set(["creating", "waking", "working"]);
/** States whose box is up or coming up: a new model or mode is fetched by the bridge at once (apps/server's isAwake). */
const AWAKE = new Set(["creating", "waking", "working", "idle"]);
export const MAX_QUEUED_MESSAGES = 20;

/**
 * apps/server's DorkView (apps/server/src/data.ts) for what a cloud session has; the rest is empty until its phase lands. The PR
 * fields (prUrl, prState, prs) come from the PRs the session follows (src/runtime/prState.ts), the previews from src/runtime/previews.ts,
 * the images (shared screenshots, Chat details' Artifacts) from src/runtime/chatImages.ts: read for one session only, so the list
 * stays one cheap query; an opened chat reads its session and gets them.
 */
export const dorkView = (r: Row, subs: SubRow[] = [], previews: Preview[] = [], images: SharedImage[] = []) => ({
  id: r.id,
  title: r.title,
  repo: r.repo,
  branch: r.branch,
  provider: r.provider,
  // A worker whose box never came up is in error until it is tried again, with the reason (startFailure.ts), not asleep.
  state: shownState(r),
  archived: !!r.archived,
  preview: r.preview ?? undefined,
  previews,
  images,
  ...(isUnread(r) ? { unread: true } : {}),
  // Codex's pair is `codexModel` (apps/server's view); its model and effort columns hold it.
  ...(r.provider === "codex" && r.model ? { codexModel: { model: r.model, effort: r.effort || "high" } } : {}),
  codexModelChoices: list<{ model: string; efforts: string[] }>(r.codex_model_choices),
  model: r.model ?? undefined,
  effort: r.effort ?? undefined,
  fast: !!r.fast,
  agentModel: r.agent_model ?? undefined,
  agentEffort: r.agent_effort ?? undefined,
  modelChoices: list<AgentModelChoice>(r.model_choices),
  // Moved to another runtime (agentSwitch.ts), which takes over with the next message: the picker says so under it.
  ...(r.switch_pending ? { switchPending: true } : {}),
  buildId: r.build_id,
  mode: r.mode,
  location: r.location === "local" ? ("local" as const) : r.location === "mac" ? ("mac" as const) : ("cloud" as const),
  ...(r.location === "mac" && r.box_stage && (r.state === "creating" || r.state === "waking") && isMacStage(r.box_stage) ? { macStage: r.box_stage } : {}),
  // The size its box is on, and a resize under way (src/runtime/resize.ts): the chat shows that as one quiet line.
  ...(MACHINE_TYPES.includes(r.machine_size as MachineType) ? { machineSize: r.machine_size as MachineType } : {}),
  ...(resizingOf(r) ? { resizing: resizingOf(r)! } : {}),
  parentId: r.parent_id ?? null,
  // The seed its face is drawn from (the New dork dialog's preview); absent: the face is drawn from its id.
  ...(r.face_seed ? { faceSeed: r.face_seed } : {}),
  // A worker's own word on what it does, and that only the owner can unblock it (status_set): its row in the nerd's Sessions list.
  ...(r.status_note ? { statusNote: r.status_note } : {}),
  // The kind of task its model was picked for from the member's roster (src/runtime/roster.ts): its row says the model and why.
  ...(r.roster_role ? { rosterRole: r.roster_role } : {}),
  // The provider its guide prefers for that task, not connected when it started: its card says so once, with Connect.
  ...(r.roster_prefers ? { rosterPrefers: r.roster_prefers } : {}),
  ...(r.needs_you ? { needsAttention: true, attention: { kind: "agent" as const, text: r.needs_you } } : {}),
  ...prFields(subs),
  ...(r.created_by ? { createdBy: { id: r.created_by, name: r.created_by_name ?? "" } } : {}),
  ...(startFailure(r) ? { error: startFailure(r)! } : r.last_error && r.state === "error" ? { error: r.last_error } : {}),
  lastActivityAt: r.last_activity_at,
  createdAt: r.created_at,
});

/** A face seed (apps/web DorkFace): what New dork picked, short and URL-safe. */
const FACE_SEED = /^[A-Za-z0-9_-]{1,64}$/;

const member = createMiddleware<ApiEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

/** The org's session :id, or null (another org's is the same 404 as none). */
async function sessionOf(c: Context<ApiEnv>): Promise<Row | null> {
  const row = (await getSession(renv(c), c.req.param("id")!)) as Row | null;
  return row && row.org_id === c.req.param("orgId") && !row.deleting ? row : null;
}
const noSession = () => fail(404, "not_found", "No such worker");

const readJson = async <T>(c: Context<ApiEnv>): Promise<Partial<T>> => ((await c.req.json().catch(() => ({}))) ?? {}) as Partial<T>;
const by = (c: Context<ApiEnv>) => ({ id: c.get("userId"), name: c.get("user").name, email: c.get("user").email });

const api = new Hono<ApiEnv>();

/** An attachment for a message a member is writing (raw bytes in the body) -> 201 {id}; the message names it as dorks-image:<id>. */
api.post("/images", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD_BYTES) return fail(413, "too_large", "Images can be at most 8 MB");
  try {
    return c.json(await uploadImage(renv(c), c.req.param("orgId")!, new Uint8Array(await c.req.arrayBuffer())), 201);
  } catch (e) {
    if (e instanceof ImageError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

/** A link card (src/runtime/linkCards.ts) for a link a dork shared: the page's title, description, image and domain, or the fallback card. */
api.get("/links", async (c) => {
  try {
    const env = renv(c);
    const orgId = c.req.param("orgId")!;
    const { card } = await linkCard(env, orgId, c.req.query("url") ?? "", { keepIcon: (src, bytes) => keepIcon(env, orgId, src, bytes) });
    return c.json(card, 200, { "cache-control": "private, max-age=3600" });
  } catch (e) {
    if (e instanceof LinkError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

/**
 * {q, limit?} -> {messages: MessageHit[]}: what was said in the workspace's live chats that matches `q` (each word a prefix), newest
 * first (src/runtime/messageSearch.ts). The phone's search lists them under the dorks, workers and pull requests it finds itself.
 */
api.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").slice(0, 200);
  const messages = await searchMessages(renv(c), c.req.param("orgId")!, q, Number(c.req.query("limit")) || undefined);
  return c.json({ messages }, 200, { "cache-control": "private, no-store" });
});

api.get("/dorks", async (c) => {
  const archived = c.req.query("archived") === "true" ? 1 : 0;
  const me = c.get("userId");
  const list = () =>
    c.env.DB.prepare("select * from runtime_sessions where org_id = ? and archived = ? and deleting = 0 order by last_activity_at desc limit ?")
      .bind(c.req.param("orgId")!, archived, LIST_LIMIT)
      .all<Row>();
  let { results } = await list();
  // Every member has a dork (src/runtime/baseDork.ts): one with none gets their base dork here, on the app's first list, and a
  // worker of theirs with no dork moves under their primary. Nothing to do (no extra query) once both hold.
  const own = (r: Row) => r.created_by === me && !r.parent_id;
  if (!archived && (!results.some((r) => own(r) && r.mode === "nerd") || results.some((r) => own(r) && r.mode !== "nerd"))) {
    await ensureBaseDork(renv(c), c.req.param("orgId")!, { id: me, name: c.get("user").name });
    ({ results } = await list());
  }
  const ids = results.map((r) => r.id);
  const [subs, previews, primary] = await Promise.all([
    subscriptionsBySession(renv(c), ids),
    previewsOf(renv(c), ids),
    archived ? null : primaryDorkId(renv(c), c.req.param("orgId")!, c.get("userId")),
  ]);
  return c.json(results.map((r) => ({ ...dorkView(r, subs.get(r.id), previews.get(r.id)), ...(r.id === primary ? { primary: true } : {}) })));
});

api.post("/dorks", async (c) => {
  const b = await readJson<{
    repo: string;
    message: string;
    title: string;
    provider: string;
    model: string;
    effort: string;
    mode: string;
    buildId: string | null;
    setup: boolean;
    location: string;
    faceSeed: string;
    parentId: string;
  }>(c);
  // "linux" names the cloud sandbox (packages/shared location.ts).
  const location = b.location === undefined ? "cloud" : parseDorkLocation(b.location);
  if (!location) return fail(400, "invalid", "location must be linux, mac or local");
  b.location = location;
  if (b.faceSeed !== undefined && (typeof b.faceSeed !== "string" || !FACE_SEED.test(b.faceSeed))) return fail(400, "invalid", "faceSeed must be 1 to 64 letters, digits, - or _");
  // Local: on the starter's own Mac, connected now (Settings' `local`); its agents use the CLI logins there.
  const macId = b.location === "local" ? await connectedMac(renv(c), c.get("userId")) : null;
  if (b.location === "local" && !macId) return fail(412, "onboarding_incomplete", "Open the Dorks app on your Mac, signed in, to start a local worker.");
  // OpenCode is not in cloud sessions yet. Neither an agent nor a model named: the member's model roster picks both (engine.ts
  // withRosterPick: a dork on its orchestrator pick, a worker on the pick for its task), Claude on Opus when it has none.
  const provider = b.provider ?? (b.model ? "claude" : undefined);
  // A pi dork (src/runtime/brain.ts): its brain runs in the Worker, behind PI_BRAIN. It is a coordinator: no repository, no box.
  if (provider === "pi") {
    if (!piBrainOn(renv(c), c.req.param("orgId")!)) return fail(400, "invalid", "pi dorks are not on for this team");
    if (b.repo || (b.mode !== undefined && b.mode !== "nerd")) return fail(400, "invalid", "a pi dork is a coordinator: mode nerd, no repository");
    if (b.location !== "cloud") return fail(400, "invalid", "a pi dork runs in the cloud");
  } else if (provider !== undefined && provider !== "claude" && provider !== "antigravity" && provider !== "codex" && provider !== "devin")
    return fail(400, "invalid", provider === "opencode" ? "opencode is not in cloud workers yet" : "provider must be claude, antigravity, codex or devin");
  // Claude takes a model from the known list (the agent's own list is checked once it reports one, in POST /dorks/:id/model).
  const modelError = provider === "claude" ? claudeModelError(b.model) : undefined;
  if (modelError) return fail(400, "invalid", modelError);
  if (provider === "devin") {
    // Devin's login is one person's: a team session uses its starter's (src/runtime/agentAccounts.ts); a personal workspace, its owner's.
    const owner = await personalOwner(renv(c), c.req.param("orgId")!);
    if (owner && owner !== c.get("userId")) return fail(403, "forbidden", "Use Devin from your own workspace.");
    try {
      claudeChoice([], b.model, b.effort);
    } catch (e) {
      if (e instanceof ChoiceError) return fail(400, "invalid", e.message);
      throw e;
    }
  }
  if (provider === "antigravity" && b.model != null && b.model !== "") {
    if (typeof b.model !== "string" || !AGY_SLUG.test(b.model)) return fail(400, "invalid", "an Antigravity model is a slug from agy models");
    const offered = await antigravityModels(renv(c), (await credentialOrg(renv(c), c.req.param("orgId")!, c.get("userId"), "antigravity")) ?? c.req.param("orgId")!);
    if (offered.length && !offered.some((m) => m.model === b.model)) return fail(400, "invalid", `${b.model} is not offered by Antigravity`);
  }
  // Codex: a model the ChatGPT plan offers (any well-formed one before its list is known) and one of its efforts; none is Codex's default.
  let codex: { model: string; effort: string } | null = null;
  if (provider === "codex") {
    try {
      codex = codexChoice(await codexModels(renv(c), (await credentialOrg(renv(c), c.req.param("orgId")!, c.get("userId"), "codex")) ?? c.req.param("orgId")!), b.model, b.effort);
    } catch (e) {
      if (e instanceof CodexError) return fail(400, "invalid", e.message);
      throw e;
    }
  }
  if (b.buildId !== undefined && b.buildId !== null && typeof b.buildId !== "string") return fail(400, "invalid", "buildId must be a string");
  if (typeof b.message !== "string" || !b.message.trim()) return fail(400, "invalid", "message is required");
  if (new TextEncoder().encode(b.message).length > MAX_MESSAGE_BYTES) return fail(400, "invalid", "message is too long");
  // A nerd (the app's Nerds strip) is a coordinator (src/runtime/crew.ts): no repository of its own, it runs workers in theirs.
  if (b.mode === "nerd" && b.repo) return fail(400, "invalid", "a nerd works in no repository");
  if (b.mode === "nerd" && b.location === "mac") return fail(400, "invalid", "a dork plans in the cloud: start its Mac work as a worker");
  const mode = provider === "pi" ? "nerd" : b.mode === "chat" || b.mode === "code" || b.mode === "nerd" ? b.mode : b.repo ? "code" : "chat";
  // Under one of the member's own dorks (New session with a dork picked): its worker, as dork_create starts one (src/runtime/crew.ts).
  let parent: { id: string; title: string } | null = null;
  // A worker always starts in a dork: with none named, in the member's primary (made first if they have none, src/runtime/baseDork.ts).
  if (mode !== "nerd" && (b.parentId === undefined || b.parentId === null)) b.parentId = (await ensureBaseDork(renv(c), c.req.param("orgId")!, { id: c.get("userId"), name: c.get("user").name })).id;
  if (b.parentId !== undefined && b.parentId !== null) {
    if (typeof b.parentId !== "string" || mode === "nerd") return fail(400, "invalid", "parentId names a dork that a worker starts under");
    parent = await renv(c)
      .DB.prepare("select id, title from runtime_sessions where id = ? and org_id = ? and mode = 'nerd' and created_by = ? and deleting = 0 and archived = 0")
      .bind(b.parentId, c.req.param("orgId")!, c.get("userId"))
      .first<{ id: string; title: string }>();
    if (!parent) return fail(404, "not_found", "No dork of yours with that id");
  }
  // A member's dorks: a primary and at most MAX_SPECIALIST_DORKS specialists (packages/shared modes.ts).
  if (mode === "nerd" && !(await roomForDork(renv(c), c.req.param("orgId")!, c.get("userId"))))
    return fail(409, "conflict", `You have ${MAX_DORKS} dorks, the most one person can have. Archive one to start another.`);
  try {
    const { id } = await runtimeEngine(renv(c)).startSession(c.req.param("orgId")!, {
      mode,
      repo: b.repo || undefined,
      instructions: b.message,
      title: typeof b.title === "string" ? b.title : "",
      provider,
      model: provider === "codex" ? (codex?.model ?? null) : b.model || null,
      // Antigravity's effort is part of its model slug; Codex's is the one its model offers.
      effort: provider === "antigravity" ? null : provider === "codex" ? (codex?.effort ?? null) : (b.effort ?? null),
      // Omitted: the org's default build; null: the base machine (apps/server's POST /api/dorks).
      buildId: b.buildId,
      setup: b.setup === true,
      by: by(c),
      local: macId ? { macId } : null,
      ...(b.location === "mac" ? { location: "mac" as const } : {}),
      accountUser: c.get("userId"),
      faceSeed: b.faceSeed,
      // The owner wrote its first message, so it shows as theirs, not the dork's.
      ...(parent ? { parentId: parent.id } : {}),
    });
    // The member's first dork becomes their primary (stored here, at first run).
    if (mode === "nerd") await primaryDorkId(renv(c), c.req.param("orgId")!, c.get("userId"));
    // The model it will run on, as stored (the roster's pick; a Claude session with none named runs on Opus; omitted: the agent's default).
    const stored = await renv(c).DB.prepare("select provider, model, effort from runtime_sessions where id = ?").bind(id).first<{ provider: string; model: string | null; effort: string | null }>();
    const model = stored?.provider === "codex" || stored?.provider === "antigravity" ? undefined : (stored?.model ?? (provider === "claude" ? b.model || DEFAULT_CLAUDE_MODEL : b.model));
    return c.json({
      id,
      ...(model && model !== "default" ? { model } : {}),
      ...(stored && !b.provider && !b.model ? { provider: stored.provider, ...(stored.model ? { picked: { model: stored.model, effort: stored.effort } } : {}) } : {}),
    });
  } catch (e) {
    if (e instanceof SessionRefused) return fail(412, "onboarding_incomplete", e.message);
    throw e;
  }
});

api.get("/dorks/:id", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const env = renv(c);
  const top = row.mode === "nerd" && !row.parent_id;
  const [subs, previews, images, queue, changes, primary, artifacts] = await Promise.all([
    sessionSubscriptions(env, row.id),
    previewsOf(env, [row.id]),
    sharedImages(env, row.org_id, row.id),
    queueOf(env, row.id),
    selfChanges(env, row.id),
    top ? primaryDorkId(env, row.org_id, c.get("userId")) : null,
    listArtifacts(env, row.id),
  ]);
  // What the dork set up for itself (src/runtime/selfConfig.ts): its standing instructions and its latest changes, for its Details.
  const self = { ...(row.instructions ? { instructions: row.instructions } : {}), ...(changes.length ? { selfChanges: changes } : {}) };
  return c.json({ ...dorkView(row, subs, previews.get(row.id), images), ...self, ...(primary === row.id ? { primary: true } : {}), artifacts, queue, commands: list(row.agent_commands) ?? [] });
});

/** Makes a dork the caller's primary (home opens it; only it messages first). Only a live dork the caller started. */
api.post("/dorks/:id/primary", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  if (row.mode !== "nerd" || row.parent_id) return fail(400, "invalid", "Only a dork can be your primary, not a worker");
  if (row.archived) return fail(409, "archived", "Restore this dork first");
  if (row.created_by !== c.get("userId")) return fail(403, "forbidden", "Only a dork you started can be your primary");
  const before = await primaryDorkId(renv(c), row.org_id, c.get("userId"));
  await setPrimaryDork(renv(c), row.org_id, c.get("userId"), row.id);
  await Promise.all([publishChange(renv(c), row.org_id, row.id), before && before !== row.id ? publishChange(renv(c), row.org_id, before) : null]);
  return c.json({});
});

/** A document or table the dork's brain saved (brainArtifacts.ts): its card and Details › Artifacts open it. */
api.get("/dorks/:id/artifacts/:artifactId", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const artifact = await getArtifact(renv(c), row.id, c.req.param("artifactId"));
  if (!artifact) return fail(404, "not_found", "No such artifact");
  return c.json(artifact);
});

api.patch("/dorks/:id", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  // Its name, its face (`faceSeed`, docs/modes.md "Dorks": changed in place at the top of its Details), or both. When workers are marked
  // done is the member's (PUT /api/member-settings), not a dork's.
  const { title, faceSeed } = await readJson<{ title?: string; faceSeed?: string }>(c);
  if (title === undefined && faceSeed === undefined) return fail(400, "invalid", "title or faceSeed is required");
  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 120)) return fail(400, "invalid", "title must be 1 to 120 characters");
  if (faceSeed !== undefined && (typeof faceSeed !== "string" || !FACE_SEED.test(faceSeed))) return fail(400, "invalid", "faceSeed must be 1 to 64 letters, digits, - or _");
  if (title !== undefined) await c.env.DB.prepare("update runtime_sessions set title = ?, name_from = null, version = version + 1 where id = ?").bind(title.trim(), row.id).run();
  if (faceSeed !== undefined) await c.env.DB.prepare("update runtime_sessions set face_seed = ?, version = version + 1 where id = ?").bind(faceSeed, row.id).run();
  await publishChange(renv(c), row.org_id, row.id);
  return c.json({});
});

api.delete("/dorks/:id", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  if (await isLastDork(renv(c), row)) return fail(409, "last_dork", LAST_DORK);
  await deleteSession(renv(c), row.id);
  await promotePrimaryAfterRemoval(renv(c), row);
  return c.json({});
});

/** A message's text, or the error response for it. */
function checkText(text: unknown): string | Response {
  if (typeof text !== "string" || !text.trim()) return fail(400, "invalid", "text is required");
  if (new TextEncoder().encode(text).length > MAX_MESSAGE_BYTES) return fail(400, "invalid", "text is too long");
  return text;
}

/**
 * Sends a message now: the machine wakes or steers the session and the message goes to its command stream (the bridge takes it).
 * null, or the refusal. The frame carries its cid as `id` (packages/shared commandFrame): the bridge dedupes and acks by it. It is
 * accepted only if the machine accepts it, in the same batch (lifecycle.ts outbox): a session archived meanwhile gets nothing.
 * `cid`: the sending client's id for the message, its cid, so a retry of a send whose answer was lost is not sent twice, and the
 * transcript's echo names it (the client swaps its optimistic row for it). `already`: what the caller found in the outbox under
 * that cid, when it looked. `defer`: answer once the message is in the outbox; its append to the stream, a sleeping box's wake
 * and the org feed's invalidation go on after the response (lifecycle.ts Patch.defer). `seen`: the queue's head as just read.
 */
async function deliverNow(
  env: RuntimeEnv,
  row: Row,
  text: string,
  who: { id: string; name: string } | null,
  opts: { cid?: string; already?: { session_id: string } | null; defer?: boolean; seen?: { next: Queued | null }; context?: MessageContext; laps?: Laps } = {},
): Promise<Response | null> {
  if (row.archived) return fail(409, "archived", "This worker is archived");
  if (!realtimeFromEnv(env)) return fail(412, "not_configured", "Realtime is not configured");
  const { cid } = opts;
  const prior = () => env.DB.prepare("select session_id from runtime_command_outbox where cid = ?").bind(cid).first<{ session_id: string }>();
  const sent = (p: { session_id: string } | null) => (p ? (p.session_id === row.id ? null : fail(409, "conflict", "That message id is taken")) : undefined);
  // Claimed before the command exists, so the bridge finds the attachments it names (get_image) as soon as it takes the message.
  // For a coordinator, any worker reports held while it was idle ride along with this wake so it stays aware without being woken earlier.
  const [already, held] = await Promise.all([
    cid && opts.already === undefined ? prior() : (opts.already ?? null),
    row.mode === "nerd" ? heldReports(env, row.id) : Promise.resolve([]),
    claimImages(env, row.org_id, row.id, text),
  ]);
  opts.laps?.lap("claim");
  if (already) return sent(already) ?? null;
  const digest = held.length ? heldDigest(held.map((h) => h.text)) : undefined;
  try {
    const r = await dispatch(
      env,
      row.id,
      { t: "user_message" },
      {
        queued: true,
        command: messageCommand(text, who, { cid, context: opts.context, held: digest }),
        read: true,
        defer: opts.defer,
        seen: opts.seen && { row, next: opts.seen.next },
        laps: opts.laps,
      },
    );
    if (!r || r.rejected) return fail(409, "archived", "This worker is archived");
  } catch (error) {
    // The same send twice at once: the other one's outbox insert won.
    const raced = cid ? sent(await prior()) : undefined;
    if (raced === undefined) throw error;
    return raced;
  }
  if (held.length) {
    const clear = clearHeldReports(
      env,
      held.map((h) => h.cid),
    ).catch((e) => console.error("crew: could not clear held reports", e instanceof Error ? e.message : e));
    if (opts.defer) {
      try {
        waitUntil(clear);
      } catch {
        // outside a Worker invocation (tests): the promise still runs
      }
    } else await clear;
  }
  return null;
}

/** A client's id for a message (deliverNow's `cid`): absent, or 16-64 characters a command id may hold. */
const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

async function deliverQuestionResponse(env: RuntimeEnv, row: Row, raw: unknown): Promise<Response | null> {
  const submitted = questionSubmission.safeParse(raw);
  if (!submitted.success) return fail(400, "invalid", "Select valid options for each question.");
  if (row.archived) return fail(409, "archived", "This worker is archived");
  if (!realtimeFromEnv(env)) return fail(412, "not_configured", "Realtime is not configured");

  const key = new TextEncoder().encode(`${row.id}|${submitted.data.id.toLowerCase()}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  const cid = "question-" + Array.from(hash.subarray(0, 24), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const exists = () => env.DB.prepare("select 1 from runtime_command_outbox where cid = ?").bind(cid).first();
  if (await exists()) return null;

  const { text, response } = questionNotification(submitted.data);
  const command = { cid, body: JSON.stringify({ t: "notify", id: cid, text, response, kinds: [], prs: [] }), by: "question" };
  try {
    const result = await dispatch(env, row.id, { t: "notify" }, { queued: true, command, read: true });
    return !result || result.rejected ? fail(409, "archived", "This worker is archived") : null;
  } catch (error) {
    // A concurrent submission can win the outbox insert. The committed response is the one the agent sees.
    if (!(await exists())) throw error;
    return null;
  }
}

/**
 * Sends a chat message immediately or delivers a question card response as a notification. `context` (optional): the sender's time
 * zone, locale and, when shared, coarse location (packages/shared messageContext.ts); a field it cannot read is dropped, never refused.
 *
 * It answers once the message is accepted: two round trips to D1, whatever the box is doing. The first reads the session, the
 * outbox under the client's id and the queue's head together; the second is the transition's batch. A sleeping box wakes after
 * the response, and the message reaches the agent when its bridge is back (the transcript's echo says so). `Server-Timing` names
 * each step's cost (serverTiming.ts).
 */
api.post("/dorks/:id/messages", async (c) => {
  const timing = laps(c.get("startedAt"));
  timing.lap("auth");
  const env = renv(c);
  const body = await readJson<{ text?: string; questionResponse?: unknown; context?: unknown; cid?: unknown }>(c);
  const cid = typeof body.cid === "string" && CLIENT_ID.test(body.cid) ? body.cid : undefined;
  const [row, already, next] = await Promise.all([
    sessionOf(c),
    cid ? env.DB.prepare("select session_id from runtime_command_outbox where cid = ?").bind(cid).first<{ session_id: string }>() : null,
    nextQueued(env, c.req.param("id")!),
  ]);
  timing.lap("read");
  if (!row) return noSession();
  if (body.questionResponse !== undefined) return (await deliverQuestionResponse(env, row, body.questionResponse)) ?? c.json({});
  const text = checkText(body.text);
  if (typeof text !== "string") return text;
  if (body.cid !== undefined && cid === undefined) return fail(400, "invalid", "cid must be 16-64 letters, digits, - or _");
  const who = by(c);
  const refused = await deliverNow(env, row, text, { id: who.id, name: who.name }, { cid, already, defer: true, seen: { next }, context: parseMessageContext(body.context), laps: timing });
  return refused ?? c.json({}, 200, { "server-timing": timing.header() });
});

// The queue (apps/server services/dorks.ts queueMessage, takeQueued, reorderQueue): messages for when the agent's current turn ends,
// each its own turn, in the queue's order (oldest first unless reordered). The lifecycle releases the first at every turn boundary
// (lifecycle.ts, release_queue). Every change here bumps the session's version, so a transition that read the queue lands only if
// the queue is still as it read it.
export type QueuedMessage = { id: string; text: string; createdAt: number; by?: { id: string; name: string } };
async function queueOf(env: RuntimeEnv, sessionId: string): Promise<QueuedMessage[]> {
  const { results } = await env.DB.prepare("select id, text, by_id, by_name, created_at from runtime_queued_messages where session_id = ? order by position, created_at, rowid")
    .bind(sessionId)
    .all<{ id: string; text: string; by_id: string | null; by_name: string | null; created_at: number }>();
  return results.map((r) => ({ id: r.id, text: r.text, createdAt: r.created_at, ...(r.by_id ? { by: { id: r.by_id, name: r.by_name ?? "" } } : {}) }));
}

/**
 * {text, context?} -> {queued}: queued while a turn runs (or is about to); with none running it is sent now (`queued: false`). Only
 * a message sent now carries its `context`: the queue keeps text alone.
 */
api.post("/dorks/:id/queue", async (c) => {
  let row = await sessionOf(c);
  if (!row) return noSession();
  const body = await readJson<{ text: string; context?: unknown }>(c);
  const text = checkText(body.text);
  if (typeof text !== "string") return text;
  const env = renv(c);
  const who = by(c);
  for (let attempt = 0; attempt < 6; attempt++) {
    if (row.archived) return fail(409, "archived", "This worker is archived");
    if (!BUSY.has(row.state)) return (await deliverNow(env, row, text, { id: who.id, name: who.name }, { context: parseMessageContext(body.context) })) ?? c.json({ queued: false });
    const n = (await env.DB.prepare("select count(*) as n from runtime_queued_messages where session_id = ?").bind(row.id).first<{ n: number }>())?.n ?? 0;
    if (n >= MAX_QUEUED_MESSAGES) return fail(429, "limit", `at most ${MAX_QUEUED_MESSAGES} messages can wait in the queue`);
    await claimImages(env, row.org_id, row.id, text);
    // Only into the session as read: one that went idle meanwhile gets the message now instead (the next attempt). Last in line.
    const [ins] = await env.DB.batch([
      env.DB.prepare(
        `insert into runtime_queued_messages (id, session_id, org_id, text, by_id, by_name, created_at, position)
           select ?, ?, ?, ?, ?, ?, ?, (select coalesce(max(position), 0) + 1 from runtime_queued_messages where session_id = ?)
           where (select version from runtime_sessions where id = ?) = ?`,
      ).bind(crypto.randomUUID(), row.id, row.org_id, text, who.id, who.name, Date.now(), row.id, row.id, row.version),
      env.DB.prepare("update runtime_sessions set version = version + 1 where id = ? and version = ?").bind(row.id, row.version),
    ]);
    if (ins.meta.changes === 1) {
      await publishChange(env, row.org_id, row.id);
      return c.json({ queued: true });
    }
    row = await sessionOf(c);
    if (!row) return noSession();
  }
  return fail(409, "conflict", "The worker kept changing; try again");
});

/**
 * {ids}: puts the queue in this order (the composer's drag handle). Ids no longer queued (one just went out) are skipped, and a
 * message `ids` leaves out (queued meanwhile) keeps its place after them, so a reorder racing the queue never loses a message.
 */
api.put("/dorks/:id/queue", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const { ids } = await readJson<{ ids: unknown }>(c);
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((x): x is string => typeof x === "string")) return fail(400, "invalid", "ids must list the queued messages' ids");
  const env = renv(c);
  const current = (await queueOf(env, row.id)).map((q) => q.id);
  const named = ids.filter((qid, i) => current.includes(qid) && ids.indexOf(qid) === i);
  const order = [...named, ...current.filter((qid) => !named.includes(qid))];
  await env.DB.batch([
    ...order.map((qid, i) => env.DB.prepare("update runtime_queued_messages set position = ? where id = ? and session_id = ?").bind(i + 1, qid, row.id)),
    env.DB.prepare("update runtime_sessions set version = version + 1 where id = ?").bind(row.id),
  ]);
  await publishChange(env, row.org_id, row.id);
  return c.json({});
});

/**
 * Send now while a turn runs: the message goes first in the queue and the turn stops, without the Stop's hold, so the stopped turn's
 * end releases it as the next turn (before the rest of the queue). Steering it in instead would leave it unread until the agent's
 * next step, which a long command can hold off for minutes. False when no turn was running to stop (it had ended meanwhile).
 */
async function sendFirst(c: Context<ApiEnv>, row: Row, qid: string): Promise<boolean | Response> {
  const env = renv(c);
  const [moved] = await env.DB.batch([
    env.DB.prepare("update runtime_queued_messages set position = (select coalesce(min(position), 0) - 1 from runtime_queued_messages where session_id = ?) where id = ? and session_id = ?").bind(
      row.id,
      qid,
      row.id,
    ),
    env.DB.prepare("update runtime_sessions set version = version + 1 where id = ?").bind(row.id),
  ]);
  if (moved.meta.changes !== 1) return fail(404, "not_found", "that message is no longer queued");
  const cid = crypto.randomUUID().replaceAll("-", "");
  const r = await dispatch(env, row.id, { t: "interrupt" }, { command: { cid, body: JSON.stringify({ t: "interrupt", id: cid }), by: c.get("userId") }, sendFirst: qid });
  return !!r?.effects.includes("interrupt_agent");
}

/**
 * Takes a message out of the queue; `send` sends it now instead: while a turn runs it stops it and goes next (sendFirst), otherwise
 * (the agent starting up, or idle with the queue held by a Stop) it is delivered at once.
 */
async function takeQueued(c: Context<ApiEnv>, send: boolean) {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const env = renv(c);
  const qid = c.req.param("qid") ?? "";
  const q = await env.DB.prepare("select text, by_id, by_name from runtime_queued_messages where id = ? and session_id = ?")
    .bind(qid, row.id)
    .first<{ text: string; by_id: string | null; by_name: string | null }>();
  if (!q) return fail(404, "not_found", "that message is no longer queued");
  if (send && row.archived) return fail(409, "archived", "This worker is archived");
  if (send && row.state === "working" && realtimeFromEnv(env)) {
    const stopped = await sendFirst(c, row, qid);
    if (stopped !== false) return stopped === true ? c.json({}) : stopped;
  }
  const [del] = await env.DB.batch([
    env.DB.prepare("delete from runtime_queued_messages where id = ? and session_id = ?").bind(qid, row.id),
    env.DB.prepare("update runtime_sessions set version = version + 1 where id = ?").bind(row.id),
  ]);
  // Released or taken meanwhile; for a send, the turn that ended under it released it, which is what was asked.
  if (del.meta.changes !== 1) return send && row.state === "working" ? c.json({}) : fail(404, "not_found", "that message is no longer queued");
  if (send) {
    const refused = await deliverNow(env, (await sessionOf(c)) ?? row, q.text, q.by_id ? { id: q.by_id, name: q.by_name ?? "" } : null);
    if (refused) return refused;
  } else await publishChange(env, row.org_id, row.id);
  return c.json({});
}
api.delete("/dorks/:id/queue/:qid", (c) => takeQueued(c, false));
api.post("/dorks/:id/queue/:qid/send", (c) => takeQueued(c, true));

/**
 * {clientId, viewing}: this client shows the dork's chat now (a heartbeat every VIEWING_HEARTBEAT_MS while it is on screen and the app
 * in front), or left it. A dork's turn that ends while its owner shows its chat on any device is not pushed (src/runtime/push.ts).
 */
api.post("/dorks/:id/viewing", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const { clientId, viewing } = await readJson<{ clientId: string; viewing: boolean }>(c);
  if (typeof clientId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) return fail(400, "invalid", "clientId is 8 to 64 letters, digits, dashes and underscores");
  await setViewing(renv(c), c.get("userId"), clientId, viewing === false ? null : row.id);
  return c.json({});
});

/** The member read the chat (on any device): it stops showing as unread. */
api.post("/dorks/:id/read", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  if (isUnread(row)) {
    await c.env.DB.prepare("update runtime_sessions set read_at = ?, version = version + 1 where id = ?").bind(Date.now(), row.id).run();
    await publishChange(renv(c), row.org_id, row.id);
  }
  return c.json({});
});

/**
 * Stores a session's agent settings and, while its box is up, asks the bridge to fetch its configuration again (a fetch_configure
 * command, as apps/server's enqueueConfigure): it restarts the agent on the same session with them once the current turn is over.
 * Asleep, they apply at the next wake. `agent_model`/`agent_effort` wait for the agent to confirm the new ones.
 */
export async function reconfigure(env: RuntimeEnv, row: Row, set: Record<string, string | number | null>) {
  const cols = Object.keys(set);
  const stmts = [env.DB.prepare(`update runtime_sessions set ${cols.map((k) => `${k} = ?`).join(", ")}, version = version + 1 where id = ?`).bind(...cols.map((k) => set[k]), row.id)];
  const cid = `cfg-${crypto.randomUUID().replaceAll("-", "")}`;
  const awake = AWAKE.has(row.state) && !row.archived && !!realtimeFromEnv(env);
  if (awake)
    stmts.push(
      env.DB.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values (?, ?, ?, ?, 'worker', ?)").bind(
        cid,
        row.id,
        row.org_id,
        JSON.stringify({ t: "fetch_configure" }),
        Date.now(),
      ),
    );
  await env.DB.batch(stmts);
  if (awake) await sendCommands(env, [cid]);
  await publishChange(env, row.org_id, row.id);
}

/**
 * The model, effort and fast mode {model, effort, fast} names for a session, checked against what its agent offers (apps/server
 * services/models.ts chooseModel); empty is the agent's default. A bad choice throws a ChoiceError or CodexError.
 */
export async function modelChoiceFor(env: RuntimeEnv, row: Row, b: { model?: unknown; effort?: unknown; fast?: unknown }): Promise<{ model: string | null; effort: string | null; fast: number }> {
  const offered = list<AgentModelChoice>(row.model_choices) ?? [];
  if (row.provider === "codex") {
    // An effort on Codex's default model names the model that default runs (the one Codex confirmed, else its default).
    const named = b.model || (b.effort ? (row.model ?? row.agent_model ?? CODEX_DEFAULT_MODEL) : b.model);
    const pair = codexChoice(offered.length ? offered : await codexModels(env, (await credentialOrg(env, row.org_id, row.account_user_id ?? null, "codex")) ?? row.org_id), named, b.effort);
    return { model: pair?.model ?? null, effort: pair?.effort ?? null, fast: 0 };
  }
  if (row.provider === "antigravity") {
    const m = b.model;
    if (m !== undefined && m !== null && m !== "") {
      if (typeof m !== "string" || !AGY_SLUG.test(m)) throw new ChoiceError("an Antigravity model is a slug from agy models");
      const choices = offered.length ? offered : await antigravityModels(env, (await credentialOrg(env, row.org_id, row.account_user_id ?? null, "antigravity")) ?? row.org_id);
      if (choices.length && !choices.some((x) => x.model === m)) throw new ChoiceError(`${m} is not offered by Antigravity`);
    }
    return { model: (m as string) || null, effort: null, fast: 0 };
  }
  // Before the agent reports its models, the known list decides; after, the agent's own list does.
  const unknown = row.provider === "claude" && !offered.length ? claudeModelError(b.model) : undefined;
  if (unknown) throw new ChoiceError(unknown);
  const v = claudeChoice(offered, b.model, b.effort, row.provider === "devin" ? false : b.fast);
  return { model: v.model ?? null, effort: v.effort ?? null, fast: v.fast ? 1 : 0 };
}

/** Puts a session on `next` (modelChoiceFor's): its next turn runs on it. False when it already runs on it. */
export async function applyModelChoice(env: RuntimeEnv, row: Row, next: { model: string | null; effort: string | null; fast: number }) {
  if (next.model === row.model && next.effort === row.effort && next.fast === (row.fast ?? 0)) return false;
  await reconfigure(env, row, { ...next, agent_model: null, agent_effort: null });
  return true;
}

/**
 * {model, effort, fast, provider?}: the session's model (apps/server services/models.ts chooseModel); empty is the agent's default. A
 * `provider` other than its own moves it to that runtime (agentSwitch.ts): a fresh session there, briefed with a handoff.
 */
api.post("/dorks/:id/model", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  if (row.archived) return fail(409, "archived", "This worker is archived");
  const env = renv(c);
  const b = await readJson<{ model: unknown; effort: unknown; fast: unknown; provider: unknown }>(c);
  if (b.provider !== undefined && b.provider !== null && b.provider !== row.provider) {
    if (typeof b.provider !== "string") return fail(400, "invalid", "provider must be a string");
    try {
      await switchRuntime(env, row, b.provider, b);
    } catch (e) {
      if (e instanceof SwitchError) return fail(e.status, e.code, e.message);
      if (e instanceof CodexError || e instanceof ChoiceError) return fail(400, "invalid", e.message);
      throw e;
    }
    return c.json({});
  }
  let next: { model: string | null; effort: string | null; fast: number };
  try {
    next = await modelChoiceFor(env, row, b);
  } catch (e) {
    if (e instanceof CodexError || e instanceof ChoiceError) return fail(400, "invalid", e.message);
    throw e;
  }
  await applyModelChoice(env, row, next);
  return c.json({});
});

/**
 * {model, effort}: a Codex session the bridge stopped on a model the ChatGPT plan lacks (codex_models) goes on with one it offers
 * (apps/server chooseCodexModel): the session wakes with it.
 */
api.post("/dorks/:id/codex-model", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  if (row.archived) return fail(409, "archived", "This worker is archived");
  const b = await readJson<{ model: unknown; effort: unknown }>(c);
  const model = typeof b.model === "string" ? b.model : "";
  const effort = typeof b.effort === "string" ? b.effort : "";
  const choices = list<{ model: string; efforts: string[] }>(row.codex_model_choices);
  if (row.provider !== "codex" || row.state !== "error" || !choices?.some((x) => x.model === model && x.efforts.includes(effort)))
    return fail(400, "invalid", "choose an available Codex model after the sandbox stops");
  await c.env.DB.prepare("update runtime_sessions set model = ?, effort = ?, codex_model_choices = null, agent_model = null, agent_effort = null, version = version + 1 where id = ?")
    .bind(model, effort, row.id)
    .run();
  const r = await dispatch(renv(c), row.id, { t: "user_message" });
  if (!r || r.rejected) return fail(409, "archived", "This worker is archived");
  return c.json({});
});

/**
 * {mode}: code or nerd (packages/shared modes.ts). A cloud session keeps the mode it started with: a nerd is started as one (the
 * Nerds strip's +), and a code session stays code.
 */
api.post("/dorks/:id/mode", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const { mode } = await readJson<{ mode: unknown }>(c);
  if (mode !== "code" && mode !== "nerd") return fail(400, "invalid", "mode must be code or nerd");
  if (row.archived) return fail(409, "archived", "This worker is archived");
  if (mode !== (row.mode === "nerd" ? "nerd" : "code")) return fail(400, "invalid", mode === "nerd" ? "Start a nerd from the Nerds strip instead" : "A nerd stays a nerd");
  return c.json({});
});

api.post("/dorks/:id/interrupt", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const cid = crypto.randomUUID().replaceAll("-", "");
  await dispatch(renv(c), row.id, { t: "interrupt" }, realtimeFromEnv(renv(c)) ? { command: { cid, body: JSON.stringify({ t: "interrupt", id: cid }), by: c.get("userId") } } : {});
  return c.json({});
});

/** {theme} -> {url}: a fresh live view of the worker's computer for the Computer tab (src/runtime/desktop.ts). Never wakes it. */
api.post("/dorks/:id/desktop", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  c.header("Cache-Control", "no-store");
  const { theme } = await readJson<{ theme: string }>(c);
  try {
    return c.json({ url: await desktopUrl(renv(c), row, { theme: theme === "dark" ? "dark" : "light" }) });
  } catch (e) {
    if (e instanceof DesktopError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

/** {archived: boolean}: archiving pauses the box (and stops a running turn); unarchiving never wakes it. */
/** A debug ID for this session (handlemotion/dorks docs/debugging.md): pasted into another session of the org, its agent may read this one, read-only, for 24 hours. */
api.post("/dorks/:id/debug-id", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  c.header("Cache-Control", "no-store");
  return c.json(await mintDebugId(renv(c), row, c.get("userId")));
});

api.post("/dorks/:id/archive", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const { archived } = await readJson<{ archived: boolean }>(c);
  if (typeof archived !== "boolean") return fail(400, "invalid", "archived must be a boolean");
  if (archived && (await isLastDork(renv(c), row))) return fail(409, "last_dork", LAST_DORK);
  await dispatch(renv(c), row.id, { t: archived ? "archive" : "unarchive" });
  if (archived) await promotePrimaryAfterRemoval(renv(c), row);
  return c.json({});
});

// Preview comments (src/runtime/comments.ts): every member comments, replies and resolves; a comment is edited by its writer and
// deleted by them or an owner/admin (apps/server's `moderates`).
const commentFail = (e: unknown) => {
  if (e instanceof CommentError) return fail(e.status, e.code, e.message);
  throw e;
};
const writer = (c: Context<ApiEnv>) => ({ id: c.get("userId"), name: c.get("user").name });
/** The worker's machine: the size it is on, how far it may grow, the time and Boat cost on each size, its resizes (src/runtime/resize.ts). */
api.get("/dorks/:id/machine", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return c.json(await machineView(renv(c), row));
});

api.get("/dorks/:id/comments", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return c.json(await listComments(renv(c), row.id));
});
api.post("/dorks/:id/comments", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const b = await readJson<{ body: unknown; anchor: unknown; port: unknown }>(c);
  return addComment(renv(c), row, { body: b.body, anchor: b.anchor, port: b.port }, writer(c)).then((v) => c.json(v), commentFail);
});
api.post("/dorks/:id/comments/:cid/replies", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const b = await readJson<{ body: unknown }>(c);
  return replyComment(renv(c), row, c.req.param("cid")!, b.body, "owner", writer(c)).then((v) => c.json(v), commentFail);
});
api.patch("/dorks/:id/comments/:cid", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const b = await readJson<{ body: unknown; resolved: unknown }>(c);
  return changeComment(renv(c), row, c.req.param("cid")!, { body: b.body, resolved: b.resolved }, "owner", writer(c)).then(() => c.json({}), commentFail);
});
api.delete("/dorks/:id/comments/:cid", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return deleteComment(renv(c), row, c.req.param("cid")!, writer(c), c.get("role") !== "member").then(() => c.json({}), commentFail);
});
// The Files tab (src/runtime/files.ts): the sandbox's checkouts, read and saved through its bridge (a `call` command, its "ret" in
// events). Never cached: the answer is the box's state now.
const filesFail = (e: unknown) => {
  if (e instanceof FilesError) return fail(e.status, e.code, e.message);
  throw e;
};
const fresh = (c: Context<ApiEnv>, v: unknown) => {
  c.header("Cache-Control", "no-store");
  return c.json(v as object);
};
api.get("/dorks/:id/workspace", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return workspaceRoots(renv(c), row).then((v) => fresh(c, v), filesFail);
});
api.get("/dorks/:id/workspace/tree", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return workspaceTree(renv(c), row, c.req.query("root")).then((v) => fresh(c, v), filesFail);
});
api.get("/dorks/:id/workspace/changes", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return workingChanges(renv(c), row).then((v) => fresh(c, v), filesFail);
});
api.get("/dorks/:id/workspace/file", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return readWorkspaceFile(renv(c), row, c.req.query("root"), c.req.query("path")).then((v) => fresh(c, v), filesFail);
});
api.put("/dorks/:id/workspace/file", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const b = await readJson<{ root: unknown; path: unknown; contents: unknown; sha: unknown }>(c);
  return writeWorkspaceFile(renv(c), row, b.root, b.path, b.contents, b.sha).then((v) => fresh(c, v), filesFail);
});
// A side chat is a provider-native branch on the session's sandbox. Membership and session ownership use the same boundary as messages.
api.get("/dorks/:id/side-chats", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return bridgeCall(renv(c), row, "side-chat.list", {}).then((v) => fresh(c, v), filesFail);
});
api.get("/dorks/:id/side-chats/:chat", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return bridgeCall(renv(c), row, "side-chat.get", { id: c.req.param("chat") }).then((v) => fresh(c, v), filesFail);
});
api.post("/dorks/:id/side-chats/:chat", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const { requestId, text } = await readJson<{ requestId: string; text: string }>(c);
  if (typeof requestId !== "string" || typeof text !== "string" || text.length > 4000) return fail(400, "invalid", "Invalid side chat message.");
  return bridgeCall(renv(c), row, "side-chat.send", { id: c.req.param("chat"), requestId, text }).then((v) => fresh(c, v), filesFail);
});
api.post("/dorks/:id/side-chats/:chat/stop", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return bridgeCall(renv(c), row, "side-chat.stop", { id: c.req.param("chat") }).then(() => c.json({}), filesFail);
});
/** The composer's `@` menu: the bridge's latest listing (works while the box sleeps). */
api.get("/dorks/:id/files", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  return c.json(await searchFiles(renv(c), row.id, c.req.query("q") ?? "", Number(c.req.query("limit")) || 50));
});

/** The transcript (src/runtime/events.ts): ?before= | ?after=, &limit=; the same seq numbers the app's live s2 read assigns. */
api.get("/dorks/:id/events", async (c) => {
  const row = await sessionOf(c);
  if (!row) return noSession();
  const num = (k: string) => {
    const v = c.req.query(k);
    return v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v);
  };
  const timeout = AbortSignal.timeout(EVENTS_READ_TIMEOUT_MS);
  const signal = AbortSignal.any([timeout, c.req.raw.signal]);
  try {
    return c.json(await listEvents(renv(c), row.org_id, row.id, { before: num("before"), after: num("after"), limit: num("limit") }, signal));
  } catch (e) {
    if (timeout.aborted) return fail(504, "timeout", "The transcript took too long to load. Try again.");
    throw e;
  }
});

const started = createMiddleware<ApiEnv>(async (c, next) => {
  c.set("startedAt", Date.now());
  await next();
});
sessionApi.route("/v1/orgs/:orgId/api", new Hono<ApiEnv>().use("*", started, session, member).route("/", api));
