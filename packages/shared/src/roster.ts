// The model roster (docs/roster.md): per member, which models their dorks pick for the workers they start, at which effort, for
// which kind of task, and the hard rules that bind the picks. Kept apart from the rest of @dorks/shared so the brain Worker and the
// bridge can import just this (`@dorks/shared/roster`).
//
// A roster follows what the member pays for: each model belongs to a runtime (Claude Code, Codex, Antigravity), and a model is
// available only while its runtime is connected (a subscription or a key). Picks skip what is not available and fall back down the
// roster's own order, so a roster written for three subscriptions still works on one, and changes as soon as a connection does.

/** The kinds of task a model is picked for. `orchestrator` is the dork itself; the rest are its workers. */
export const ROSTER_ROLES = ["orchestrator", "code", "architecture", "ui", "creative", "review", "research", "computer", "specs"] as const;
export type RosterRole = (typeof ROSTER_ROLES)[number];
export const isRosterRole = (r: unknown): r is RosterRole => typeof r === "string" && (ROSTER_ROLES as readonly string[]).includes(r);

export const ROSTER_ROLE_LABEL: Record<RosterRole, string> = {
  orchestrator: "Orchestration",
  code: "Code",
  architecture: "Architecture",
  ui: "UI",
  creative: "Creative and polish",
  review: "Review",
  research: "Research",
  computer: "Computer use and visual checks",
  specs: "Specs and plans",
};

/** The runtimes a roster model runs on: the box agents that take a named model. */
export const ROSTER_RUNTIMES = ["claude", "codex", "antigravity"] as const;
export type RosterRuntime = (typeof ROSTER_RUNTIMES)[number];
export const isRosterRuntime = (r: unknown): r is RosterRuntime => typeof r === "string" && (ROSTER_RUNTIMES as readonly string[]).includes(r);

/** Who makes the models of each runtime, and the subscription that pays for them. */
export const ROSTER_RUNTIME_INFO: Record<RosterRuntime, { provider: string; via: string }> = {
  claude: { provider: "Anthropic", via: "Claude Code" },
  codex: { provider: "OpenAI", via: "Codex" },
  antigravity: { provider: "Google", via: "Antigravity" },
};

export const ROSTER_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type RosterEffort = (typeof ROSTER_EFFORTS)[number];
export const isRosterEffort = (e: unknown): e is RosterEffort => typeof e === "string" && (ROSTER_EFFORTS as readonly string[]).includes(e);

/** One model in a roster. `efforts` are the levels to use it at, the first the usual one. */
export interface RosterModel {
  /** `runtime:model`, e.g. `claude:opus`, `codex:gpt-6.2-sol`. */
  id: string;
  runtime: RosterRuntime;
  /** What the runtime is started with: a Claude alias, a Codex model, an Antigravity family (its effort makes the slug). */
  model: string;
  name: string;
  /** What it is best at, in the member's words. */
  strengths: string;
  roles: RosterRole[];
  efforts: RosterEffort[];
}

export interface Roster {
  models: RosterModel[];
  /** Hard rules, one per line, in the member's words (the dork reads them; `maxEffort` and roles are enforced). */
  rules: string[];
  /** Free notes in markdown, read by the dork with the rest. */
  notes: string;
  /** The highest effort any pick may use (e.g. `xhigh` for "no max reasoning"); absent: no cap. */
  maxEffort?: RosterEffort;
  /** Where it came from: built from the member's connections, a template, or edited. */
  source: "default" | "template" | "custom";
}

export interface RosterModelView extends RosterModel {
  provider: string;
  /** Its runtime is connected for this member now. */
  available: boolean;
}

/** What the member has connected, by runtime. */
export type RosterConnections = Record<RosterRuntime, boolean>;

export interface RosterPick {
  role: RosterRole;
  modelId: string;
  runtime: RosterRuntime;
  model: string;
  name: string;
  effort: RosterEffort;
  /** Why it is not what was asked for (a model not available, not for this role, an effort over the cap), when it is not. */
  note?: string;
}

export interface RosterView {
  roster: Omit<Roster, "models"> & { models: RosterModelView[] };
  connected: RosterConnections;
  /** Each role's pick from the available models; null when none is available for it. */
  picks: Record<RosterRole, RosterPick | null>;
  /** The guide the dorks read: rules, notes and the available models. */
  markdown: string;
  templates: { id: string; name: string; description: string }[];
}

/** The models a roster can name (the ones the runtimes offer today), with what each is known for. */
export const ROSTER_CATALOG: Omit<RosterModel, "roles" | "efforts" | "strengths">[] = [
  { id: "claude:opus", runtime: "claude", model: "opus", name: "Opus 5.5" },
  { id: "claude:fable", runtime: "claude", model: "fable", name: "Fable 5.2" },
  { id: "claude:sonnet", runtime: "claude", model: "sonnet", name: "Sonnet 5.5" },
  { id: "claude:haiku", runtime: "claude", model: "haiku", name: "Haiku 5.5" },
  { id: "codex:gpt-6.2-astra", runtime: "codex", model: "gpt-6.2-astra", name: "Astra 6.2" },
  { id: "codex:gpt-6.2-sol", runtime: "codex", model: "gpt-6.2-sol", name: "Sol 6.2" },
  { id: "codex:gpt-6.1-sol", runtime: "codex", model: "gpt-6.1-sol", name: "Sol 6.1" },
  { id: "antigravity:gemini-4-neon", runtime: "antigravity", model: "gemini-4-neon", name: "Neon 4" },
];

/** Other names a model goes by (full ids, a dork's shorthand), for matching what a dork asks for. */
const ALIASES: Record<string, string[]> = {
  "claude:opus": ["claude-opus-5-5", "opus 5.5"],
  "claude:fable": ["claude-fable-5-2", "fable 5.2"],
  "claude:sonnet": ["claude-sonnet-5-5", "sonnet 5.5"],
  "claude:haiku": ["claude-haiku-5-5", "haiku 5.5"],
  "codex:gpt-6.2-astra": ["astra", "gpt astra 6.2", "gpt-6.2 astra"],
  "codex:gpt-6.2-sol": ["sol", "gpt sol 6.2", "gpt-6.2 sol"],
  "codex:gpt-6.1-sol": ["gpt sol 6.1", "gpt-6.1 sol"],
  "antigravity:gemini-4-neon": ["neon", "gemini 4 neon", "gemini neon", "gemini-4-neon-high", "gemini-4-neon-medium"],
};

const m = (id: string, strengths: string, roles: RosterRole[], efforts: RosterEffort[]): RosterModel => {
  const c = ROSTER_CATALOG.find((x) => x.id === id)!;
  return { ...c, strengths, roles, efforts };
};

/** The roster a member starts with: sensible picks from the runtimes they have connected (Claude alone when none is). */
export function defaultRoster(connected: RosterConnections): Roster {
  const models: RosterModel[] = [];
  const claude = connected.claude || (!connected.codex && !connected.antigravity);
  if (claude) {
    models.push(m("claude:opus", "Merge-ready code, architecture, everyday UI and running the crew", ["orchestrator", "code", "architecture", "ui", "review", "specs"], ["high", "medium"]));
    models.push(m("claude:fable", "Creative work, UI systems and polish", ["creative", "ui"], ["high", "medium"]));
    models.push(m("claude:sonnet", "Quick fixes, research and reviews", ["code", "research", "review", "computer"], ["medium", "high"]));
  }
  if (connected.codex) {
    models.push(
      m(
        "codex:gpt-6.2-sol",
        "Reviews, sweeps, deep dives and computer use",
        ["review", "research", "computer", ...(claude ? [] : (["orchestrator", "code", "architecture", "ui", "specs"] as RosterRole[]))],
        ["high", "medium"],
      ),
    );
    models.push(m("codex:gpt-6.2-astra", "Reviews and visual checks", ["review", "computer"], ["high", "medium"]));
  }
  if (connected.antigravity) {
    models.push(
      m(
        "antigravity:gemini-4-neon",
        "Orchestration, specs and research",
        ["orchestrator", "specs", "research", ...(claude || connected.codex ? [] : (["code", "ui", "review", "computer"] as RosterRole[]))],
        ["high", "medium"],
      ),
    );
  }
  return { models, rules: [], notes: "", source: "default" };
}

/** The owner's own roster, as an importable template: Claude writes the code, OpenAI checks it, Gemini runs the crew. */
export const OWNER_ROSTER: Roster = {
  models: [
    m("antigravity:gemini-4-neon", "Orchestration and specs", ["orchestrator", "specs"], ["high", "medium"]),
    m("claude:opus", "The default for merge-ready code, architecture and everyday UI", ["code", "architecture", "ui", "orchestrator", "specs"], ["high"]),
    m("claude:fable", "Creative work, UI systems and polish", ["creative", "ui"], ["high", "medium"]),
    m("codex:gpt-6.2-astra", "Reviews, sweeps, deep dives and computer use", ["review", "research", "computer"], ["high", "medium"]),
    m("codex:gpt-6.2-sol", "Reviews, sweeps, deep dives and computer use", ["review", "research", "computer"], ["high", "medium"]),
    m("codex:gpt-6.1-sol", "Reviews and sweeps, when 6.2 is busy", ["review", "research", "computer"], ["high", "medium"]),
  ],
  rules: ["Claude writes all code; OpenAI models only review, research, use the computer and do visual checks.", "No max reasoning.", "Keep judgement, architecture and UI on Claude."],
  notes: "",
  maxEffort: "xhigh",
  source: "template",
};

export const ROSTER_TEMPLATES: { id: string; name: string; description: string; roster: Roster }[] = [
  { id: "owner", name: "Claude builds, OpenAI checks", description: "Neon 4 runs the crew, Opus and Fable write the code, Astra and Sol review and check", roster: OWNER_ROSTER },
];

export const MAX_ROSTER_MODELS = 24;
const MAX_RULES = 20;
const MAX_TEXT = 300;
const MAX_NOTES = 4000;

export class RosterError extends Error {}

/** One model of a roster from untrusted JSON, or a RosterError. */
function parseModel(x: unknown): RosterModel {
  const e = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  if (!isRosterRuntime(e.runtime)) throw new RosterError("runtime must be claude, codex or antigravity");
  if (typeof e.model !== "string" || !/^[a-zA-Z0-9._:-]{1,64}$/.test(e.model)) throw new RosterError("model must be a model id");
  const id = e.runtime + ":" + e.model;
  const named = typeof e.name === "string" ? e.name.trim().slice(0, 60) : "";
  const name = named || (ROSTER_CATALOG.find((c) => c.id === id)?.name ?? e.model);
  const efforts = Array.isArray(e.efforts) ? [...new Set(e.efforts.filter(isRosterEffort))] : [];
  if (!efforts.length) throw new RosterError(name + " needs at least one effort");
  const roles = Array.isArray(e.roles) ? [...new Set(e.roles.filter(isRosterRole))] : [];
  const strengths = typeof e.strengths === "string" ? e.strengths.trim().slice(0, MAX_TEXT) : "";
  return { id, runtime: e.runtime, model: e.model, name, strengths, roles, efforts };
}

/** A roster from untrusted JSON (the Settings page's PUT), or a RosterError saying what is wrong. */
export function parseRoster(raw: unknown): Roster {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!o) throw new RosterError("a roster is an object");
  if (!Array.isArray(o.models)) throw new RosterError("models must be a list");
  if (o.models.length > MAX_ROSTER_MODELS) throw new RosterError("at most " + MAX_ROSTER_MODELS + " models");
  const models: RosterModel[] = [];
  for (const x of o.models as unknown[]) {
    const m = parseModel(x);
    if (models.some((y) => y.id === m.id)) throw new RosterError(m.id + " is listed twice");
    models.push(m);
  }
  const rules = (Array.isArray(o.rules) ? o.rules : [])
    .filter((r): r is string => typeof r === "string")
    .map((r) => r.trim().slice(0, MAX_TEXT))
    .filter(Boolean);
  if (rules.length > MAX_RULES) throw new RosterError("at most " + MAX_RULES + " rules");
  if (o.maxEffort != null && !isRosterEffort(o.maxEffort)) throw new RosterError("maxEffort must be low, medium, high, xhigh or max");
  const notes = typeof o.notes === "string" ? o.notes.slice(0, MAX_NOTES) : "";
  const source = o.source === "default" || o.source === "template" ? o.source : "custom";
  return { models, rules, notes, ...(isRosterEffort(o.maxEffort) ? { maxEffort: o.maxEffort } : {}), source };
}

const EFFORT_ORDER: RosterEffort[] = [...ROSTER_EFFORTS];
const capEffort = (e: RosterEffort, max?: RosterEffort): RosterEffort => (max && EFFORT_ORDER.indexOf(e) > EFFORT_ORDER.indexOf(max) ? max : e);

/** The roster's models with their provider and whether the member can run them now. */
export function rosterModels(roster: Roster, connected: RosterConnections): RosterModelView[] {
  return roster.models.map((x) => ({ ...x, provider: ROSTER_RUNTIME_INFO[x.runtime].provider, available: connected[x.runtime] }));
}

/** The roster model a dork's `model` names: its id, model, name or another of its names, case and spacing aside. */
export function findRosterModel<T extends RosterModel>(models: T[], name: string): T | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  return (
    models.find((x) => x.id.toLowerCase() === n || x.model.toLowerCase() === n || x.name.toLowerCase() === n) ??
    models.find((x) => (ALIASES[x.id] ?? []).includes(n)) ??
    // An Antigravity slug carries its effort (gemini-4-neon-high).
    models.find((x) => x.runtime === "antigravity" && n.startsWith(x.model.toLowerCase() + "-"))
  );
}

/** The words of a task that tell its kind, checked in this order; anything else is code. */
const ROLE_WORDS: [RosterRole, RegExp][] = [
  ["review", /\b(review|audit|sweep|second opinion|check (the|this|that|their) (pr|code|diff))/i],
  ["computer", /\b(computer use|visual check|click through|desktop app|screenshot (every|all|the)|qa pass|walk through the (app|site))/i],
  ["research", /\b(research|investigate|deep dive|compare|survey|look into|find out)\b/i],
  ["specs", /\b(spec|specs|plan the|write a plan|design doc|rfc)\b/i],
  ["architecture", /\b(architecture|architect|refactor|restructure|migrate|data model)\b/i],
  ["creative", /\b(polish|animation|animate|motion|illustration|landing page|creative|delight)\b/i],
  ["ui", /\b(ui|page|component|layout|screen|settings page|style|css|design)\b/i],
];

/** The kind of task a brief is, from its words: the role a dork's worker is picked for when it names none. */
export function inferRole(message: string): RosterRole {
  return ROLE_WORDS.find(([, re]) => re.test(message))?.[0] ?? "code";
}

const pickOf = (x: RosterModelView, role: RosterRole, effort: RosterEffort, note?: string): RosterPick => ({
  role,
  modelId: x.id,
  runtime: x.runtime,
  model: x.model,
  name: x.name,
  effort,
  ...(note ? { note } : {}),
});

/** The first available model for a role, in roster order; null when the roster has none. */
function forRole(models: RosterModelView[], role: RosterRole): RosterModelView | undefined {
  return models.find((x) => x.available && x.roles.includes(role));
}

/**
 * The model and effort for a task, from the roster: the model asked for when it is available and the roster lets it do this kind of
 * task, else the role's pick, else the first available model. The effort asked for when the model is used at it, else its usual one,
 * never over `maxEffort`. Null when nothing in the roster is available (the caller keeps its own safe default).
 */
export function pickModel(roster: Roster, connected: RosterConnections, ask: { role?: RosterRole; model?: string; effort?: string; message?: string } = {}): RosterPick | null {
  const models = rosterModels(roster, connected);
  const role = ask.role ?? (ask.message ? inferRole(ask.message) : "code");
  const effortFor = (x: RosterModelView) => {
    const asked = isRosterEffort(ask.effort) ? ask.effort : undefined;
    const e = asked && x.efforts.includes(asked) ? asked : x.efforts[0]!;
    return capEffort(e, roster.maxEffort);
  };
  const effortNote = (x: RosterModelView, e: RosterEffort) =>
    isRosterEffort(ask.effort) && ask.effort !== e
      ? roster.maxEffort && EFFORT_ORDER.indexOf(ask.effort) > EFFORT_ORDER.indexOf(roster.maxEffort)
        ? ask.effort + " is over the roster's cap (" + roster.maxEffort + ")"
        : x.name + " is used at " + x.efforts.join(" or ") + ", not " + ask.effort
      : undefined;
  let why: string | undefined;
  if (ask.model) {
    const want = findRosterModel(models, ask.model);
    if (!want) why = ask.model + " is not in the roster";
    else if (!want.available) why = want.name + " is not available (" + ROSTER_RUNTIME_INFO[want.runtime].via + " is not connected)";
    else if (ask.role && !want.roles.includes(role)) why = "the roster does not use " + want.name + " for " + ROSTER_ROLE_LABEL[role].toLowerCase();
    else {
      const e = effortFor(want);
      return pickOf(want, ask.role ? role : want.roles.includes(role) ? role : (want.roles[0] ?? role), e, effortNote(want, e));
    }
  }
  const x = forRole(models, role) ?? models.find((y) => y.available);
  if (!x) return null;
  const e = effortFor(x);
  const notes = [why ? why + ", so " + x.name : undefined, effortNote(x, e)].filter(Boolean);
  return pickOf(x, role, e, notes.length ? notes.join("; ") : undefined);
}

/** Each role's pick. */
export function rosterPicks(roster: Roster, connected: RosterConnections): Record<RosterRole, RosterPick | null> {
  return Object.fromEntries(ROSTER_ROLES.map((r) => [r, pickModel(roster, connected, { role: r })])) as Record<RosterRole, RosterPick | null>;
}

/**
 * The guide a dork reads (its coordinator guidance, the Pi brain's prompt): the rules, the notes, and the models it may pick from now,
 * only the available ones, each with what it is for and its efforts. Empty when nothing is available.
 */
export function rosterMarkdown(roster: Roster, connected: RosterConnections): string {
  const models = rosterModels(roster, connected).filter((x) => x.available);
  if (!models.length) return "";
  const lines = ["# Model roster", ""];
  lines.push(
    "Pick each worker's model and effort from this list with dork_create's role, model and effort. Only these models are available; a model not listed is refused and replaced by the role's pick.",
  );
  if (roster.rules.length || roster.maxEffort) {
    lines.push("", "## Hard rules", "");
    for (const r of roster.rules) lines.push("- " + r);
    if (roster.maxEffort && roster.maxEffort !== "max") lines.push("- Never above " + roster.maxEffort + " effort.");
  }
  lines.push("", "## Models", "");
  for (const x of models)
    lines.push(
      "- **" +
        x.name +
        "** (" +
        x.provider +
        ", model " +
        JSON.stringify(x.model) +
        "): " +
        (x.strengths || "no notes") +
        ". For " +
        (x.roles.map((r) => ROSTER_ROLE_LABEL[r].toLowerCase()).join(", ") || "nothing yet") +
        ". Effort " +
        x.efforts.join(" or ") +
        ".",
    );
  const picks = rosterPicks(roster, connected);
  lines.push("", "## Picks by task (role)", "");
  for (const r of ROSTER_ROLES) {
    const p = picks[r];
    if (p) lines.push("- " + r + ": " + p.name + " at " + p.effort);
  }
  if (roster.notes.trim()) lines.push("", "## Notes", "", roster.notes.trim());
  return lines.join("\n");
}

/** The whole view Settings shows. */
export function rosterView(roster: Roster, connected: RosterConnections): RosterView {
  return {
    roster: { ...roster, models: rosterModels(roster, connected) },
    connected,
    picks: rosterPicks(roster, connected),
    markdown: rosterMarkdown(roster, connected),
    templates: ROSTER_TEMPLATES.map(({ id, name, description }) => ({ id, name, description })),
  };
}

/** What each roster model is called by the model providers a Pi brain can think with (packages/shared modelProviders.ts). */
const BRAIN_IDS: Record<string, Partial<Record<string, string>>> = {
  "claude:opus": { anthropic: "claude-opus-5-5", openrouter: "anthropic/claude-opus-5.5" },
  "claude:fable": { anthropic: "claude-fable-5-2" },
  "claude:sonnet": { anthropic: "claude-sonnet-5-5" },
  "claude:haiku": { anthropic: "claude-haiku-5-5" },
  "antigravity:gemini-4-neon": { google: "gemini-4-neon" },
};

/**
 * The model a dork's Pi brain thinks with: the roster's first orchestrator that the member's model credential (`provider`: anthropic,
 * openrouter, xai, google) can call, else undefined (the provider's own default).
 */
export function brainModelId(roster: Roster, provider: string): string | undefined {
  for (const x of roster.models) if (x.roles.includes("orchestrator") && BRAIN_IDS[x.id]?.[provider]) return BRAIN_IDS[x.id]![provider];
  return undefined;
}

export const ROSTER_EFFORT_LABEL: Record<RosterEffort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };

/** A worker's model and effort for its row (`Opus 5.5 · High`, `Neon 4 · High` from `gemini-4-neon-high`), or undefined with no model. */
export function workerModelLabel(provider: string, model: string | null | undefined, effort?: string | null): string | undefined {
  const name = rosterModelName(provider, model);
  if (!name) return undefined;
  const e = provider === "antigravity" ? /-(low|medium|high|xhigh|max)$/.exec(model ?? "")?.[1] : effort;
  return isRosterEffort(e) ? name + " · " + ROSTER_EFFORT_LABEL[e] : name;
}

/** A worker's model as people say it: `Opus 5.5`, `Sol 6.2`, `Neon 4` (an Antigravity slug without its effort), else the id itself. */
export function rosterModelName(provider: string, model: string | null | undefined): string | undefined {
  if (!model) return undefined;
  if (!isRosterRuntime(provider)) return model;
  return (
    findRosterModel(
      ROSTER_CATALOG.map((c) => ({ ...c, roles: [], efforts: [], strengths: "" })),
      model,
    )?.name ?? model
  );
}
