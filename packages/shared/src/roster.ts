// The model guide (docs/roster.md): per member, one plain-text guide in their own words ("Opus for code, Fable for polish, Astra for
// review, no max reasoning") that their dorks read when they pick the model and effort for the workers they start. Kept apart from
// the rest of @dorks/shared so the brain Worker and the bridge can import just this (`@dorks/shared/roster`).
//
// The guide follows what the member pays for: each model belongs to a runtime (Claude Code, Codex, Antigravity) and can run only while
// that runtime is connected. A dork picks for itself from the guide and the list of models it can run; when it names none, or names one
// it cannot run, the pick here stands in, read from the guide's words: the models it names for that kind of task, then any it names,
// then any connected model. Rules the guide states ("Claude writes all code", "OpenAI models only review") are preferences among the
// connected models: they bind while a model they allow can run, and when none can, the best connected model takes the task and the
// pick says which provider the guide prefers (`prefers`), so the owner sees once that it is not connected.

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
export const ROSTER_RUNTIME_INFO: Record<RosterRuntime, { provider: string; via: string; family: string }> = {
  claude: { provider: "Anthropic", via: "Claude Code", family: "Claude" },
  codex: { provider: "OpenAI", via: "Codex", family: "OpenAI" },
  antigravity: { provider: "Google", via: "Antigravity", family: "Gemini" },
};

export const ROSTER_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type RosterEffort = (typeof ROSTER_EFFORTS)[number];
export const isRosterEffort = (e: unknown): e is RosterEffort => typeof e === "string" && (ROSTER_EFFORTS as readonly string[]).includes(e);
export const ROSTER_EFFORT_LABEL: Record<RosterEffort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };

/** A model the runtimes offer today. `efforts` are the levels it runs at, the first its usual one. */
export interface RosterModel {
  /** `runtime:model`, e.g. `claude:opus`, `codex:gpt-6.2-sol`. */
  id: string;
  runtime: RosterRuntime;
  /** What the runtime is started with: a Claude alias, a Codex model, an Antigravity family (its effort makes the slug). */
  model: string;
  name: string;
  efforts: RosterEffort[];
}

export interface RosterModelView extends RosterModel {
  provider: string;
  /** Its runtime is connected for this member now. */
  available: boolean;
}

export interface Roster {
  /** The member's guide, plain text or markdown, in their words. */
  guide: string;
  /** Where it came from: written for the member's connections, or edited. */
  source: "default" | "custom";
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
  /** Why it is not what was asked for (a model that cannot run, a rule, an effort over the cap), when it is not. */
  note?: string;
  /** The runtime the guide's rules prefer for this task when none of its models is connected: the pick ran on another, say so once. */
  prefers?: RosterRuntime;
}

export interface RosterView {
  roster: Roster;
  connected: RosterConnections;
  /** Every model the runtimes offer, with whether the member can run it now. */
  models: RosterModelView[];
  /** What the dorks read: the guide and the models they can run now. */
  markdown: string;
}

// Medium first: Claude Code's own default, and what a routine task needs. High is for a hard or vague task and costs more output and thinking.
const ALL: RosterEffort[] = ["medium", "high", "low", "xhigh", "max"];
/** The models a guide can name, with the words that name them in a guide. */
export const ROSTER_CATALOG: (RosterModel & { words: RegExp })[] = [
  { id: "claude:opus", runtime: "claude", model: "opus", name: "Opus 5.6", efforts: ALL, words: /\b(opus|claude-opus-5-6|claude-opus-5-5)\b/i },
  { id: "claude:fable", runtime: "claude", model: "fable", name: "Fable 5.2", efforts: ALL, words: /\b(fable|claude-fable-5-2)\b/i },
  { id: "claude:sonnet", runtime: "claude", model: "sonnet", name: "Sonnet 5.6", efforts: ["medium", "high", "low", "xhigh", "max"], words: /\b(sonnet|claude-sonnet-5-6|claude-sonnet-5-5)\b/i },
  { id: "claude:haiku", runtime: "claude", model: "haiku", name: "Haiku 5.5", efforts: ["medium", "low", "high"], words: /\b(haiku|claude-haiku-5-5)\b/i },
  { id: "codex:gpt-6.2-astra", runtime: "codex", model: "gpt-6.2-astra", name: "Astra 6.2", efforts: ["medium", "high", "low", "xhigh"], words: /\b(astra|gpt-6\.2-astra)\b/i },
  { id: "codex:gpt-6.2-sol", runtime: "codex", model: "gpt-6.2-sol", name: "Sol 6.2", efforts: ["medium", "high", "low", "xhigh"], words: /\b(sol(?! ?6\.1)|gpt-6\.2-sol)\b/i },
  { id: "codex:gpt-6.1-sol", runtime: "codex", model: "gpt-6.1-sol", name: "Sol 6.1", efforts: ["medium", "high", "low", "xhigh"], words: /\b(sol ?6\.1|gpt-6\.1-sol)\b/i },
  { id: "antigravity:gemini-4-neon", runtime: "antigravity", model: "gemini-4-neon", name: "Neon 4", efforts: ["medium", "high", "low"], words: /\b(neon|gemini-4-neon)\b/i },
  { id: "antigravity:gemini-4-carbon", runtime: "antigravity", model: "gemini-4-carbon", name: "Carbon 4", efforts: ["medium", "high", "low"], words: /\b(carbon|gemini-4-carbon)\b/i },
  { id: "antigravity:gemini-helium", runtime: "antigravity", model: "gemini-helium", name: "Helium", efforts: ["medium", "low", "high"], words: /\b(helium|gemini-helium)\b/i },
  { id: "antigravity:gemini-4-hydrogen", runtime: "antigravity", model: "gemini-4-hydrogen", name: "Hydrogen 4", efforts: ["medium", "low", "high"], words: /\b(hydrogen|gemini-4-hydrogen)\b/i },
];

/** Every model with its provider and whether the member can run it now. */
export function rosterModels(connected: RosterConnections): RosterModelView[] {
  return ROSTER_CATALOG.map(({ words: _, ...x }) => ({ ...x, provider: ROSTER_RUNTIME_INFO[x.runtime].provider, available: connected[x.runtime] }));
}

/** The guide a member starts with, written for what they have connected (Claude alone when nothing is). */
export function defaultRoster(connected: RosterConnections): Roster {
  const claude = connected.claude || (!connected.codex && !connected.antigravity);
  const lines: string[] = [];
  if (claude) {
    lines.push("Opus 5.6 for code, architecture, UI and running the crew, at medium effort, and at high effort only for a hard or vague task.");
    lines.push("Fable 5.2 for creative work and polish, at medium effort.");
    lines.push("Sonnet 5.6 for quick fixes and research, at medium effort.");
  }
  if (connected.codex) {
    if (claude) lines.push("Astra 6.2 and Sol 6.2 for review, research and visual checks, at medium effort.");
    else
      lines.push(
        "Sol 6.2 for running the crew, code, architecture, UI and research, at medium effort, and at high effort only for a hard or vague task.",
        "Astra 6.2 for review and visual checks, at medium effort.",
      );
  }
  if (connected.antigravity) {
    if (claude || connected.codex) lines.push("Neon 4 for specs and plans, at medium effort.");
    else lines.push("Neon 4 for running the crew, code, UI, review and research, at medium effort, and at high effort only for a hard or vague task.");
  }
  return { guide: lines.join("\n"), source: "default" };
}

export const MAX_GUIDE = 4000;

export class RosterError extends Error {}

/** A model named on purpose that no connected subscription can run (pickModel with `strict`). */
export class RosterModelRefused extends RosterError {}

/** A guide from untrusted JSON (the Settings page's PUT, a stored row), or a RosterError. A roster saved in the older list shape reads as text. */
export function parseRoster(raw: unknown): Roster {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!o) throw new RosterError("a guide is an object with a guide");
  if (typeof o.guide === "string") {
    if (o.guide.length > MAX_GUIDE) throw new RosterError("a guide is at most " + MAX_GUIDE + " characters");
    return { guide: o.guide, source: o.source === "default" ? "default" : "custom" };
  }
  if (!Array.isArray(o.models)) throw new RosterError("guide must be text");
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const lines = (o.models as unknown[]).map((x) => {
    const e = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    const roles = list(e.roles)
      .filter(isRosterRole)
      .map((r) => ROSTER_ROLE_LABEL[r].toLowerCase());
    return [
      str(e.name) || str(e.model),
      str(e.strengths) && ": " + str(e.strengths),
      roles.length ? ". For " + roles.join(", ") : "",
      list(e.efforts).length ? ", at " + list(e.efforts).join(" or ") + " effort." : ".",
    ].join("");
  });
  if (isRosterEffort(o.maxEffort) && o.maxEffort !== "max") lines.push("Never above " + o.maxEffort + " effort.");
  return { guide: [...lines, ...list(o.rules), str(o.notes)].filter(Boolean).join("\n").slice(0, MAX_GUIDE), source: "custom" };
}

/** The model a dork's `model` names: its id, model, name or another of its names, case and spacing aside. */
export function findRosterModel<T extends RosterModel>(models: T[], name: string): T | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  return (
    models.find((x) => x.id.toLowerCase() === n || x.model.toLowerCase() === n || x.name.toLowerCase() === n) ??
    // An Antigravity slug carries its effort (gemini-4-neon-high).
    models.find((x) => x.runtime === "antigravity" && n.startsWith(x.model.toLowerCase() + "-")) ??
    models.find((x) => ROSTER_CATALOG.find((c) => c.id === x.id)?.words.test(n))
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

// Reading a guide. It is split into sentences and lines; within one, each model named owns the words up to the next model named
// ("Opus for code, Fable for polish"), and a model with no task words of its own shares the next one's ("Astra and Sol for review").

/** The words in a guide that name a kind of task. */
const GUIDE_ROLE_WORDS: [RosterRole, RegExp][] = [
  ["orchestrator", /\b(orchestrat\w*|coordinat\w*|crew|dorks? (itself|themselves))\b/i],
  ["code", /\b(code|coding|fix(es)?|features?|implement\w*)\b/i],
  ["architecture", /\b(architect\w*|judge?ment|refactors?)\b/i],
  ["ui", /\b(ui|interfaces?|front-?end)\b/i],
  ["creative", /\b(creative|polish|animations?|motion)\b/i],
  ["review", /\b(reviews?|reviewing|sweeps?|audits?)\b/i],
  ["research", /\b(research|deep dives?|investigat\w*)\b/i],
  ["computer", /\b(computer|visual checks?)\b/i],
  ["specs", /\b(specs?|plans?|planning)\b/i],
];
const rolesIn = (text: string) => GUIDE_ROLE_WORDS.filter(([, re]) => re.test(text)).map(([r]) => r);

/** Words that name a whole provider (not one model): what a rule is about. */
const PROVIDER_WORDS: [RosterRuntime, RegExp][] = [
  ["claude", /\b(claude|anthropic)\b/i],
  ["codex", /\b(openai|codex|gpt)\b/i],
  ["antigravity", /\b(google|gemini|antigravity)\b/i],
];

const EFFORT_WORDS = /(?<!\b(no|never|not|without) )\b(low|medium|high|xhigh|extra high|max)\b/gi;
const effortsIn = (text: string): RosterEffort[] => [...text.matchAll(EFFORT_WORDS)].map((x) => (x[2]!.toLowerCase() === "extra high" ? "xhigh" : (x[2]!.toLowerCase() as RosterEffort)));

interface GuideReading {
  /** For each model named, in order: the kinds of task and the efforts the guide gives it. */
  uses: { id: string; roles: RosterRole[]; efforts: RosterEffort[] }[];
  /** Rules: a kind of task kept on one provider, or a provider kept to some kinds. */
  roleOn: Partial<Record<RosterRole, RosterRuntime[]>>;
  runtimeOnly: Partial<Record<RosterRuntime, RosterRole[]>>;
  /** The highest effort any pick may use ("no max reasoning": xhigh). */
  maxEffort?: RosterEffort;
}

/** What a guide says, from its words. A rule names a provider and no model ("Claude writes all code"; "keep UI on Claude"; "OpenAI models only review"). */
export function readGuide(guide: string): GuideReading {
  const r: GuideReading = { uses: [], roleOn: {}, runtimeOnly: {} };
  const capped = /\b(no|never( use)?|not?) max\b/i.test(guide) ? "xhigh" : undefined;
  const above = /\bnever above (low|medium|high|xhigh|extra high)\b/i.exec(guide)?.[1]?.toLowerCase();
  r.maxEffort = above ? (above === "extra high" ? "xhigh" : (above as RosterEffort)) : capped;
  for (const raw of guide.split(/\n+|;\s*|(?<=[.!?])\s+/)) {
    const clause = raw.replace(/^\s*([-*#>]+|\d+[.)])\s*/, "").trim();
    if (!clause) continue;
    const named = ROSTER_CATALOG.flatMap((c) => [...clause.matchAll(new RegExp(c.words.source, "gi"))].map((x) => ({ id: c.id, at: x.index! }))).sort((a, b) => a.at - b.at);
    const ruleText = named.length ? clause.slice(0, named[0]!.at) : clause;
    const providers = PROVIDER_WORDS.filter(([, re]) => re.test(ruleText)).map(([p]) => p);
    if (providers.length === 1) {
      const p = providers[0]!;
      const only = /\bonly\b/i.exec(ruleText);
      if (only) {
        const roles = rolesIn(ruleText.slice(only.index));
        if (roles.length) r.runtimeOnly[p] = [...new Set([...(r.runtimeOnly[p] ?? []), ...roles])];
      } else for (const role of rolesIn(ruleText)) r.roleOn[role] = [p];
    }
    const segments = named.map((n, i) => ({ id: n.id, text: clause.slice(n.at, named[i + 1]?.at ?? clause.length) }));
    const uses: GuideReading["uses"] = [];
    for (let i = segments.length - 1; i >= 0; i--) {
      const s = segments[i]!;
      const next = uses[0];
      const roles = rolesIn(s.text);
      const efforts = effortsIn(s.text);
      uses.unshift({ id: s.id, roles: roles.length || !next ? roles : next.roles, efforts: efforts.length || !next ? efforts : next.efforts });
    }
    r.uses.push(...uses);
  }
  return r;
}

const EFFORT_ORDER: RosterEffort[] = [...ROSTER_EFFORTS];
const capEffort = (e: RosterEffort, max?: RosterEffort): RosterEffort => (max && EFFORT_ORDER.indexOf(e) > EFFORT_ORDER.indexOf(max) ? max : e);

/** A kind of task in a sentence: "code", "review", but "UI". */
const taskWord = (role: RosterRole) => (ROSTER_ROLE_LABEL[role] === ROSTER_ROLE_LABEL[role].toUpperCase() ? ROSTER_ROLE_LABEL[role] : ROSTER_ROLE_LABEL[role].toLowerCase());

const ruleAllows = (g: GuideReading, x: Pick<RosterModel, "runtime">, role: RosterRole) => {
  const on = g.roleOn[role];
  const only = g.runtimeOnly[x.runtime];
  return (!on || on.includes(x.runtime)) && (!only || only.includes(role));
};

function ruleWhy(g: GuideReading, x: RosterModelView, role: RosterRole): string {
  const on = g.roleOn[role];
  if (on && !on.includes(x.runtime)) return "your guide keeps " + taskWord(role) + " on " + on.map((r) => ROSTER_RUNTIME_INFO[r].provider).join(" or ");
  return "your guide keeps " + x.provider + " models off " + taskWord(role);
}

/** The models in the order a kind of task tries them: the ones the guide names for it, then any it names, then the rest. */
function candidates(g: GuideReading, role: RosterRole): string[] {
  const ids = [...g.uses.filter((u) => u.roles.includes(role)).map((u) => u.id), ...g.uses.map((u) => u.id), ...ROSTER_CATALOG.map((c) => c.id)];
  return [...new Set(ids)];
}

/**
 * The runtime the guide's rules prefer for a kind of task when they allow none of the connected models: the one the rule keeps the task
 * on ("Claude writes all code"), else the first runtime they allow. Undefined when a connected model meets them, or when nothing can run.
 */
export function rosterPrefers(roster: Roster, connected: RosterConnections, role: RosterRole): RosterRuntime | undefined {
  return unmetRule(readGuide(roster.guide), connected, role);
}

function unmetRule(g: GuideReading, connected: RosterConnections, role: RosterRole): RosterRuntime | undefined {
  const can = ROSTER_RUNTIMES.filter((r) => connected[r]);
  if (!can.length || can.some((r) => ruleAllows(g, { runtime: r }, role))) return undefined;
  return [...(g.roleOn[role] ?? []), ...ROSTER_RUNTIMES].find((r) => !connected[r] && ruleAllows(g, { runtime: r }, role));
}

/** What the owner is told once when the guide's preferred provider for a task is not connected. */
export const preferenceUnmet = (runtime: RosterRuntime, role: RosterRole) =>
  "Your guide prefers " + ROSTER_RUNTIME_INFO[runtime].family + " for " + taskWord(role) + ", but " + ROSTER_RUNTIME_INFO[runtime].via + " isn't connected";

/**
 * The model and effort for a task when the dork does not settle it: the model asked for when it can run and the guide's rules allow
 * it (or no connected model meets them), else the first that can for this kind of task (candidates). The effort asked for when the model
 * runs at it, else the one the guide gives it, else its usual one, never over the guide's cap. Null only when nothing can run at all
 * (the caller keeps its safe default, and the start's preflight says what to connect).
 */
export function pickModel(roster: Roster, connected: RosterConnections, ask: { role?: RosterRole; model?: string; effort?: string; message?: string; strict?: boolean } = {}): RosterPick | null {
  const models = rosterModels(connected);
  const role = ask.role ?? (ask.message ? inferRole(ask.message) : "code");
  const g = readGuide(roster.guide);
  const pick = (x: RosterModelView, why?: string): RosterPick => {
    const asked = isRosterEffort(ask.effort) ? ask.effort : undefined;
    const given = g.uses.find((u) => u.id === x.id && u.efforts.some((e) => x.efforts.includes(e)))?.efforts.find((e) => x.efforts.includes(e));
    const effort = capEffort(asked && x.efforts.includes(asked) ? asked : (given ?? x.efforts[0]!), g.maxEffort);
    const effortWhy = asked && asked !== effort ? (x.efforts.includes(asked) ? asked + " is over your guide's cap (" + effort + ")" : x.name + " does not run at " + asked) : undefined;
    const note = [why ? why + ", so " + x.name : undefined, effortWhy].filter(Boolean).join("; ");
    return { role, modelId: x.id, runtime: x.runtime, model: x.model, name: x.name, effort, ...(note ? { note } : {}) };
  };
  // The rules are preferences among what can run: they bind while a connected model meets them. When none does, the best connected
  // model for the task takes it, and the pick says which provider the guide prefers.
  const prefers = unmetRule(g, connected, role);
  const allowed = (m: RosterModelView) => m.available && (!!prefers || ruleAllows(g, m, role));
  const withPrefers = (p: RosterPick): RosterPick => (prefers ? { ...p, prefers } : p);
  let why: string | undefined;
  if (ask.model) {
    const named = findRosterModel(models, ask.model);
    // A model named on purpose that cannot run is refused, not swapped for another (the owner may have no Claude left).
    if (ask.strict && (!named || !named.available))
      throw new RosterModelRefused(
        (named ? named.name + " cannot run (" + ROSTER_RUNTIME_INFO[named.runtime].via + " is not connected)" : ask.model + " is not a model dorks can run") +
          ". Models you can run now: " +
          models
            .filter((m) => m.available)
            .map((m) => m.name)
            .join(", ") +
          ".",
      );
    const want = findRosterModel(models, ask.model);
    if (!want) why = ask.model + " is not a model dorks can run";
    else if (!want.available) why = want.name + " cannot run (" + ROSTER_RUNTIME_INFO[want.runtime].via + " is not connected)";
    else if (!allowed(want)) why = ruleWhy(g, want, role);
    else return withPrefers(pick(want, prefers ? preferenceUnmet(prefers, role).replace(/^Your/, "your") : undefined));
  }
  const x = candidates(g, role)
    .map((id) => models.find((m) => m.id === id)!)
    .find(allowed);
  if (!x) return null;
  return withPrefers(pick(x, [why, prefers ? preferenceUnmet(prefers, role).replace(/^Your/, "your") : undefined].filter(Boolean).join("; ") || undefined));
}

/**
 * What a dork reads (its coordinator guidance, the Pi brain's prompt): the member's guide and the models it can run now, and the kinds
 * of task whose preferred provider is not connected. Empty when nothing can run.
 */
export function rosterMarkdown(roster: Roster, connected: RosterConnections): string {
  const models = rosterModels(connected).filter((x) => x.available);
  if (!models.length) return "";
  const g = readGuide(roster.guide);
  const formatModel = (x: RosterModelView) =>
    "- " +
    x.name +
    " (" +
    x.provider +
    ', model "' +
    x.model +
    '"): effort ' +
    x.efforts
      .map((e) => capEffort(e, g.maxEffort))
      .filter((e, i, a) => a.indexOf(e) === i)
      .join(", ") +
    "; usually " +
    x.efforts[0];
  const namedIds = [...new Set(g.uses.map((u) => u.id))];
  const guided = namedIds.map((id) => models.find((m) => m.id === id)).filter((m): m is RosterModelView => !!m);
  const others = guided.length ? models.filter((m) => !namedIds.includes(m.id)) : [];
  const lines = [
    "# Model guide",
    "",
    "Pick each worker's model and effort yourself, following the member's guide, and pass them to dork_create (model, effort, and role for the kind of task). Stick to the models named in the member's guide while they can run; do not pick other connected models unless the owner explicitly asks for one. Only the models listed below can run; naming one that cannot is refused. The guide's rules are preferences among these models: follow them whenever a listed model meets them. Effort costs usage: use the effort the guide gives, medium when it gives none, and high only for a hard or vague task (a design, a hard bug); a quick fix or a CI fix runs at medium or low.",
    "",
    "## The member's guide",
    "",
    roster.guide.trim() || "(empty: pick what fits the task)",
    "",
    "## Models you can run now",
    "",
    ...(guided.length ? guided : models).map(formatModel),
  ];
  if (others.length) lines.push("", "Other connected models (use only if the owner asks for one):", ...others.map(formatModel));
  const unmet = ROSTER_ROLES.flatMap((r) => {
    const p = unmetRule(g, connected, r);
    return p ? ["- " + r + ": " + preferenceUnmet(p, r) + "."] : [];
  });
  if (unmet.length)
    lines.push(
      "",
      "## Preferred but not connected",
      "",
      "No model listed meets the guide's rules for these kinds of task. Do not refuse them: start the worker on the best listed model for the task, and say once in your reply that the guide prefers that provider but it isn't connected (the worker's card has a Connect link).",
      "",
      ...unmet,
    );
  return lines.join("\n");
}

/** The whole view Settings shows. */
export function rosterView(roster: Roster, connected: RosterConnections): RosterView {
  return { roster, connected, models: rosterModels(connected), markdown: rosterMarkdown(roster, connected) };
}

/** What each roster model is called by the model providers a Pi brain can think with (packages/shared modelProviders.ts). */
const BRAIN_IDS: Record<string, Partial<Record<string, string>>> = {
  "claude:opus": { anthropic: "claude-opus-5-6", openrouter: "anthropic/claude-opus-5.6" },
  "claude:fable": { anthropic: "claude-fable-5-2" },
  "claude:sonnet": { anthropic: "claude-sonnet-5-6" },
  "claude:haiku": { anthropic: "claude-haiku-5-5" },
  "antigravity:gemini-4-neon": { google: "gemini-4-neon" },
  "antigravity:gemini-4-carbon": { google: "gemini-4-carbon" },
  "antigravity:gemini-helium": { google: "gemini-helium" },
  "antigravity:gemini-4-hydrogen": { google: "gemini-4-hydrogen" },
};

/**
 * The model a dork's Pi brain thinks with: the first the guide would run the crew on that the member's model credential (`provider`:
 * anthropic, openrouter, xai, google) can call, else undefined (the provider's own default).
 */
export function brainModelId(roster: Roster, provider: string): string | undefined {
  for (const id of candidates(readGuide(roster.guide), "orchestrator")) if (BRAIN_IDS[id]?.[provider]) return BRAIN_IDS[id]![provider];
  return undefined;
}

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
  return findRosterModel(ROSTER_CATALOG, model)?.name ?? model;
}
