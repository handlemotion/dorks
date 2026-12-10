// The mock server's routines (docs/automations.md): CRUD, Run now, a run history and a dork's suggestions with their Add / Dismiss
// decision, in memory, so a dork's Details and its routine cards work under `pnpm dev:mock`. Nothing fires by itself here: schedules
// and repository events need the real server (`pnpm dev`). Like the mock server, it imports nothing at runtime.
import { randomUUID } from "node:crypto";
import type { AutomationRunView, AutomationTrigger, AutomationView } from "@dorks/shared";

type Body = Record<string, unknown>;
type Answer = { status: number; body: unknown } | { error: "invalid" | "not_found"; message: string };

interface Deps {
  broadcast: (m: Record<string, unknown>) => void;
  /** Starts a session the way POST /api/dorks does; returns its id and title, or why it cannot start. */
  startSession: (repo: string, message: string, title: string) => { id: string; title: string } | { error: string };
  /** The owner added or dismissed a suggestion, or the dork withdrew it: its card closes in the dork's chat. */
  decided: (dorkId: string, routineId: string, name: string, outcome: "added" | "dismissed" | "withdrawn") => void;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The same rules the server applies, in short. */
function check(b: Body): string | null {
  if (typeof b.name !== "string" || !b.name.trim()) return "Name the automation.";
  if (!Array.isArray(b.triggers) || b.triggers.length === 0) return "Add a trigger.";
  // As the server: a routine without a dork starts sessions, so every trigger names a repository.
  if (!b.dorkId && (b.triggers as AutomationTrigger[]).some((t) => !REPO.test(t?.repo ?? ""))) return "Choose a repository for every trigger.";
  if (typeof b.instructions !== "string" || !b.instructions.trim()) return "Write what the agent should do.";
  return null;
}

export function mockAutomations({ broadcast, startSession, decided }: Deps) {
  const items = new Map<string, AutomationView>();
  const runs = new Map<string, AutomationRunView[]>();
  const changed = () => broadcast({ t: "automations" });

  /** Saves a whole definition (a PATCH merges over the saved one first). */
  const save = (id: string, b: Body, createdAt = Date.now()): AutomationView => {
    const suggested = b.suggested === true;
    const enabled = !suggested && b.enabled !== false;
    const a: AutomationView = {
      id,
      name: String(b.name).trim(),
      enabled,
      suggested,
      madeBy: b.madeBy === "dork" ? "dork" : "owner",
      triggers: b.triggers as AutomationTrigger[],
      instructions: String(b.instructions).trim(),
      model: (b.model as string | null) ?? null,
      effort: (b.effort as string | null) ?? null,
      buildId: (b.buildId as string | null) ?? null,
      // Standing jobs need the Worker's runtime: the mock keeps the target and runs every run as a session.
      dorkId: (b.dorkId as string | null) ?? null,
      dork: null,
      // A stand-in an hour out: the mock does no calendar math.
      nextRunAt: enabled && (b.triggers as AutomationTrigger[]).some((t) => t.kind === "schedule") ? Date.now() + 3_600_000 : null,
      lastRun: runs.get(id)?.[0] ?? null,
      recentRuns: runs.get(id)?.length ?? 0,
      problems: [],
      publicRepos: [],
      createdAt,
      updatedAt: Date.now(),
    };
    items.set(id, a);
    changed();
    return a;
  };

  const runNow = (a: AutomationView): Answer => {
    const t = a.triggers[0];
    if (!t) return { error: "invalid", message: "Add a trigger first: it names the repository." };
    const started = startSession(
      t.repo ?? "",
      `${a.instructions}\n\n---\nThis worker was started by the automation "${a.name}"${t.repo ? ` in ${t.repo}` : ""}. You started this run by hand, to try it.`,
      `${a.name}: Run by you`,
    );
    if ("error" in started) return { error: "invalid", message: started.error };
    const run: AutomationRunView = {
      id: randomUUID(),
      automationId: a.id,
      source: "manual",
      summary: "Run by you",
      url: null,
      repo: t.repo ?? null,
      status: "started",
      error: null,
      dork: { id: started.id, title: started.title, state: "creating", archived: false },
      createdAt: Date.now(),
    };
    runs.set(a.id, [run, ...(runs.get(a.id) ?? [])]);
    items.set(a.id, { ...a, lastRun: run, recentRuns: (runs.get(a.id) ?? []).length });
    changed();
    return { status: 201, body: run };
  };

  /** The scripted dork's job_create: a suggestion, paused until the owner adds it from its card. */
  const suggest = (dorkId: string, input: { name: string; instructions: string; triggers: AutomationTrigger[] }): AutomationView =>
    save(randomUUID(), { ...input, dorkId, suggested: true, madeBy: "dork" });

  /** The owner's Add or Dismiss on a suggestion's card. */
  const decide = (a: AutomationView, add: unknown): Answer => {
    if (typeof add !== "boolean") return { error: "invalid", message: "add must be true or false" };
    if (!a.suggested) return { error: "invalid", message: "This routine is already added." };
    if (add) save(a.id, { ...a, suggested: false, enabled: true }, a.createdAt);
    else {
      items.delete(a.id);
      changed();
    }
    if (a.dorkId) decided(a.dorkId, a.id, a.name, add ? "added" : "dismissed");
    return { status: 200, body: {} };
  };

  /** Deletes one; a suggestion's card closes as withdrawn. */
  const remove = (a: AutomationView): Answer => {
    if (a.suggested && a.dorkId) decided(a.dorkId, a.id, a.name, "withdrawn");
    items.delete(a.id);
    runs.delete(a.id);
    changed();
    return { status: 200, body: {} };
  };

  /** Answers `/api/automations[/:id[/runs|/decision]]`, or undefined for any other path. */
  const handle = (method: string, path: string, body: Body): Answer | undefined => {
    const m = /^\/api\/automations(?:\/([^/]+)(\/runs|\/decision)?)?$/.exec(path);
    if (!m) return undefined;
    const [, id, sub] = m;
    if (!id) {
      if (method === "GET") return { status: 200, body: [...items.values()].sort((x, y) => x.name.localeCompare(y.name)) };
      if (method !== "POST") return { error: "not_found", message: "Unknown route." };
      const problem = check(body);
      if (problem) return { error: "invalid", message: problem };
      return { status: 201, body: { id: save(randomUUID(), body).id } };
    }
    const a = items.get(decodeURIComponent(id));
    if (!a) return { error: "not_found", message: "This automation no longer exists." };
    if (sub === "/decision") return method === "POST" ? decide(a, body.add) : { error: "not_found", message: "Unknown route." };
    if (sub) return method === "POST" ? runNow(a) : { status: 200, body: runs.get(a.id) ?? [] };
    if (method === "GET") return { status: 200, body: a };
    if (method === "DELETE") return remove(a);
    if (method !== "PATCH") return { error: "not_found", message: "Unknown route." };
    const problem = check({ ...a, ...body });
    if (problem) return { error: "invalid", message: problem };
    // The owner turning a suggestion on adds it, as on the server.
    save(a.id, { ...a, ...body, suggested: a.suggested && body.enabled !== true }, a.createdAt);
    if (a.suggested && body.enabled === true && a.dorkId) decided(a.dorkId, a.id, a.name, "added");
    return { status: 200, body: {} };
  };
  return Object.assign(handle, { suggest });
}
