import { describe, expect, it } from "vite-plus/test";
import { brainModelId, defaultRoster, inferRole, parseRoster, pickModel, readGuide, rosterPrefers, RosterError, rosterMarkdown, rosterModelName, workerModelLabel, type Roster } from "./roster.ts";

const CLAUDE_ONLY = { claude: true, codex: false, antigravity: false };
const CODEX_ONLY = { claude: false, codex: true, antigravity: false };
const ALL = { claude: true, codex: true, antigravity: true };
const NONE = { claude: false, codex: false, antigravity: false };

/** The owner's guide, in their words. */
const OWNER: Roster = {
  source: "custom",
  guide: [
    "Neon 4 runs the crew: orchestration and specs, at high or medium effort.",
    "Opus 5.5 is the default for merge-ready code, architecture and everyday UI, at high effort.",
    "Fable 5.2 for creative work, UI systems and polish, at high or medium effort.",
    "Astra 6.2 and Sol 6.2 for review, sweeps, deep dives, research and computer use; Sol 6.1 when 6.2 is busy.",
    "Claude writes all code; OpenAI models only review, research, use the computer and do visual checks.",
    "Keep judgement, architecture and UI on Claude.",
    "No max reasoning.",
  ].join("\n"),
};
const SHORT: Roster = { source: "custom", guide: "Opus for code, Fable for polish, Astra for review, no max reasoning" };
const pick = (r: Roster, c: typeof ALL, ask: Parameters<typeof pickModel>[2]) => pickModel(r, c, ask);

describe("readGuide", () => {
  it("reads the models, the tasks and efforts each is given, the rules and the cap from the words", () => {
    const g = readGuide(OWNER.guide);
    expect(g.uses.map((u) => u.id)).toEqual(["antigravity:gemini-4-neon", "claude:opus", "claude:fable", "codex:gpt-6.2-astra", "codex:gpt-6.2-sol", "codex:gpt-6.1-sol"]);
    expect(g.uses[0]).toMatchObject({ roles: ["orchestrator", "specs"], efforts: ["high", "medium"] });
    // "Astra 6.2 and Sol 6.2 for review": Astra shares Sol's tasks.
    expect(g.uses[3]!.roles).toEqual(expect.arrayContaining(["review", "research", "computer"]));
    expect(g.roleOn).toEqual({ code: ["claude"], architecture: ["claude"], ui: ["claude"] });
    expect(g.runtimeOnly).toEqual({ codex: ["review", "research", "computer"] });
    expect(g.maxEffort).toBe("xhigh");
    const s = readGuide(SHORT.guide);
    expect(s.uses.map((u) => [u.id, u.roles])).toEqual([
      ["claude:opus", ["code"]],
      ["claude:fable", ["creative"]],
      ["codex:gpt-6.2-astra", ["review"]],
    ]);
    expect(s.maxEffort).toBe("xhigh");
  });
});

describe("pickModel", () => {
  it("runs the dork on Neon 4, code on Opus and review on Astra when everything is connected", () => {
    expect(pick(OWNER, ALL, { role: "orchestrator" })).toMatchObject({ name: "Neon 4", effort: "high" });
    expect(pick(OWNER, ALL, { message: "Fix the login bug in acme/shop" })).toMatchObject({ role: "code", name: "Opus 5.6", effort: "high" });
    expect(pick(OWNER, ALL, { message: "Review PR #12 in acme/shop for security problems" })).toMatchObject({ role: "review", name: "Astra 6.2" });
    expect(pick(OWNER, ALL, { message: "Polish the onboarding animation" })).toMatchObject({ role: "creative", name: "Fable 5.2" });
    expect(pick(SHORT, ALL, { message: "Polish the onboarding animation" })?.name).toBe("Fable 5.2");
    expect(pick(SHORT, ALL, { role: "orchestrator" })?.name).toBe("Opus 5.6");
  });

  it("follows what the member pays for, and falls back to any model it can run", () => {
    expect(pick(OWNER, CLAUDE_ONLY, { role: "orchestrator" })?.name).toBe("Opus 5.6");
    expect(pick(OWNER, CLAUDE_ONLY, { role: "review" })?.name).toBe("Opus 5.6");
    expect(pick({ source: "custom", guide: "" }, CODEX_ONLY, { role: "code" })?.runtime).toBe("codex");
    expect(pick(OWNER, NONE, { role: "code" })).toBeNull();
  });

  it("uses the model a dork asks for when it can run it and the rules allow it", () => {
    expect(pick(OWNER, ALL, { model: "claude-fable-5-2", role: "ui" })).toMatchObject({ name: "Fable 5.2", role: "ui" });
    expect(pick(OWNER, CLAUDE_ONLY, { model: "gpt-6.2-sol", role: "review" })).toMatchObject({ name: "Opus 5.6", note: expect.stringMatching(/Sol 6.2 cannot run \(Codex is not connected\)/) });
    expect(pick(OWNER, ALL, { model: "gpt-9" })).toMatchObject({ name: "Opus 5.6", note: expect.stringMatching(/gpt-9 is not a model/) });
  });

  it("refuses a model named on purpose that cannot run, when strict", () => {
    expect(() => pick(OWNER, CLAUDE_ONLY, { model: "gpt-6.2-sol", role: "review", strict: true })).toThrow(/Sol 6.2 cannot run.*Models you can run now: Opus 5.6/);
    expect(() => pick(OWNER, ALL, { model: "gpt-9", strict: true })).toThrow(/not a model dorks can run/);
    expect(pick(OWNER, ALL, { model: "neon-4", role: "specs", strict: true })).toMatchObject({ runtime: "antigravity", name: "Neon 4" });
  });

  it("binds the guide's rules while a connected model meets them: code never goes to Sol when Claude can take it", () => {
    expect(pick(OWNER, ALL, { model: "sol", role: "code" })).toMatchObject({ name: "Opus 5.6", note: expect.stringMatching(/your guide keeps code on Anthropic, so Opus 5\.6/) });
    expect(pick(OWNER, ALL, { model: "sol", role: "specs" })).toMatchObject({ name: "Neon 4", note: expect.stringMatching(/keeps OpenAI models off specs/) });
    expect(pick(OWNER, ALL, { role: "code" })?.prefers).toBeUndefined();
    expect(pick(OWNER, CODEX_ONLY, { message: "Review the billing API's invoice totals" })).toMatchObject({ name: "Astra 6.2" });
    expect(pick(OWNER, CODEX_ONLY, { role: "review" })?.prefers).toBeUndefined();
    // No rules, nothing preferred.
    expect(pick({ source: "custom", guide: "Opus for code. Sol for review." }, CODEX_ONLY, { role: "code" })).toMatchObject({ name: "Sol 6.2" });
    expect(pick({ source: "custom", guide: "Opus for code. Sol for review." }, CODEX_ONLY, { role: "code" })?.prefers).toBeUndefined();
  });

  it("treats a rule as a preference: with its provider not connected, the best connected model runs the task and says so", () => {
    // "Claude writes all code" with only Codex: Sol 6.2 (the guide's best for code among what runs), never a refusal.
    const code = pick(OWNER, CODEX_ONLY, { message: "Add the invoices table and its migration, then open a pr" });
    expect(code).toMatchObject({ role: "code", runtime: "codex", prefers: "claude", note: expect.stringMatching(/your guide prefers Claude for code, but Claude Code isn't connected, so /) });
    expect(rosterPrefers(OWNER, CODEX_ONLY, "code")).toBe("claude");
    expect(rosterPrefers(OWNER, CODEX_ONLY, "review")).toBeUndefined();
    expect(rosterPrefers(OWNER, ALL, "code")).toBeUndefined();
    // The model the dork chose stands when nothing connected meets the rule.
    expect(pick(OWNER, CODEX_ONLY, { model: "astra", role: "architecture" })).toMatchObject({ name: "Astra 6.2", prefers: "claude" });
    // "OpenAI models only review" with only Codex: code still runs, and the guide's first other provider is the one to connect.
    const only: Roster = { source: "custom", guide: "Sol for everything. OpenAI models only review." };
    expect(pick(only, CODEX_ONLY, { role: "code" })).toMatchObject({ name: "Sol 6.2", prefers: "claude" });
  });

  it("refuses only when no connected model can run the task at all", () => {
    expect(pick(OWNER, NONE, { role: "code" })).toBeNull();
    expect(pick(OWNER, NONE, { role: "review" })).toBeNull();
    expect(rosterPrefers(OWNER, NONE, "code")).toBeUndefined();
  });

  it("keeps efforts to what the model runs at and under the guide's cap", () => {
    expect(pick(OWNER, ALL, { role: "code", effort: "max" })).toMatchObject({ effort: "xhigh", note: expect.stringMatching(/over your guide's cap/) });
    expect(pick(OWNER, ALL, { role: "creative", effort: "medium" })?.effort).toBe("medium");
    expect(pick(OWNER, ALL, { role: "orchestrator", effort: "xhigh" })).toMatchObject({ effort: "high", note: expect.stringMatching(/Neon 4 does not run at xhigh/) });
    expect(pick({ source: "custom", guide: "Sonnet for everything" }, CLAUDE_ONLY, { role: "code" })?.effort).toBe("medium");
  });

  it("reads the task's kind from the brief when no role is given", () => {
    expect(inferRole("Polish the onboarding animation")).toBe("creative");
    expect(inferRole("Build the settings page")).toBe("ui");
  });

  it("recognizes Gemini Helium, Hydrogen 4 and Carbon 4 in a Gemini-dominant guide", () => {
    const gemini: Roster = {
      source: "custom",
      guide: [
        "Neon 4 for code, architecture, UI, specs, and running the crew, at medium effort, and at high effort only for a hard or vague task.",
        "Helium for quick research, light debugging, and sanity checks, at medium effort. Also tiny tweaks, boilerplate, and one-line fixes, at low effort.",
      ].join("\n"),
    };
    const both = { claude: true, codex: false, antigravity: true };
    expect(pick(gemini, both, { role: "orchestrator" })).toMatchObject({ runtime: "antigravity", model: "gemini-4-neon", name: "Neon 4", effort: "medium" });
    expect(pick(gemini, both, { message: "send a light worker to find out more" })).toMatchObject({ runtime: "antigravity", model: "gemini-helium", name: "Helium", effort: "medium" });
    expect(pick(gemini, both, { model: "helium", role: "research", strict: true })).toMatchObject({ runtime: "antigravity", model: "gemini-helium", name: "Helium", effort: "medium" });
    expect(pick(gemini, both, { model: "hydrogen", role: "research", strict: true })).toMatchObject({ runtime: "antigravity", model: "gemini-4-hydrogen", name: "Hydrogen 4", effort: "medium" });
    expect(pick(gemini, both, { model: "carbon", role: "code", strict: true })).toMatchObject({ runtime: "antigravity", model: "gemini-4-carbon", name: "Carbon 4", effort: "medium" });
    expect(rosterModelName("antigravity", "gemini-helium-medium")).toBe("Helium");
    expect(workerModelLabel("antigravity", "gemini-helium-medium")).toBe("Helium · Medium");
  });
});

describe("defaultRoster", () => {
  it("writes a guide for what is connected, Claude alone when nothing is", () => {
    expect(defaultRoster(CLAUDE_ONLY).guide).toMatch(/^Opus 5\.6 for code/);
    expect(defaultRoster(NONE).guide).toBe(defaultRoster(CLAUDE_ONLY).guide);
    expect(pick(defaultRoster(CODEX_ONLY), CODEX_ONLY, { role: "code" })?.name).toBe("Sol 6.2");
    expect(pick(defaultRoster(CODEX_ONLY), CODEX_ONLY, { role: "review" })?.name).toBe("Astra 6.2");
    expect(pick(defaultRoster(ALL), ALL, { role: "orchestrator" })?.name).toBe("Opus 5.6");
    expect(pick(defaultRoster(ALL), ALL, { role: "specs" })?.name).toBe("Neon 4");
  });
});

describe("rosterMarkdown", () => {
  it("gives the dork the guide, the models it can run and what the rules keep off them", () => {
    const md = rosterMarkdown(OWNER, CODEX_ONLY);
    expect(md).toContain("Claude writes all code");
    expect(md).toContain('- Astra 6.2 (OpenAI, model "gpt-6.2-astra")');
    expect(md).not.toContain("- Opus 5.6");
    expect(md).toContain("## Preferred but not connected");
    expect(md).toContain("Do not refuse them");
    expect(md).toContain("- code: Your guide prefers Claude for code, but Claude Code isn't connected.");
    expect(md).not.toContain("- review:");
    expect(rosterMarkdown(OWNER, ALL)).not.toContain("Preferred but not connected");
    expect(rosterMarkdown(OWNER, NONE)).toBe("");
  });

  it("lists models named in the guide first and separates other connected models", () => {
    const gemini: Roster = {
      source: "custom",
      guide: "Neon 4 for code and running the crew, at medium effort.\nHelium for quick research, at medium effort.",
    };
    const md = rosterMarkdown(gemini, { claude: true, codex: false, antigravity: true });
    expect(md).toContain("Stick to the models named in the member's guide while they can run");
    expect(md).toContain('- Neon 4 (Google, model "gemini-4-neon")');
    expect(md).toContain('- Helium (Google, model "gemini-helium")');
    expect(md).toContain("Other connected models (use only if the owner asks for one):");
    expect(md.indexOf('- Helium (Google, model "gemini-helium")')).toBeLessThan(md.indexOf("Other connected models"));
    expect(md.indexOf("Other connected models")).toBeLessThan(md.indexOf('- Haiku 5.5 (Anthropic, model "haiku")'));
  });
});

describe("parseRoster", () => {
  it("keeps a guide, refuses a broken one, and reads a roster saved as a list as text", () => {
    expect(parseRoster({ guide: "Opus for code", source: "default" })).toEqual({ guide: "Opus for code", source: "default" });
    expect(() => parseRoster({ guide: "x".repeat(5000) })).toThrow(RosterError);
    expect(() => parseRoster(null)).toThrow(RosterError);
    const old = parseRoster({
      models: [{ runtime: "claude", model: "opus", name: "Opus 5.5", strengths: "Code", roles: ["code"], efforts: ["high"] }],
      rules: ["Claude writes all code."],
      notes: "",
      maxEffort: "xhigh",
    });
    expect(old.guide).toBe("Opus 5.5: Code. For code, at high effort.\nNever above xhigh effort.\nClaude writes all code.");
    expect(pick(old, ALL, { role: "code", effort: "max" })).toMatchObject({ name: "Opus 5.6", effort: "xhigh" });
  });
});

describe("brainModelId", () => {
  it("runs a Pi dork on the first model the guide runs the crew on that its credential can call", () => {
    expect(brainModelId(OWNER, "google")).toBe("gemini-4-neon");
    expect(brainModelId(OWNER, "anthropic")).toBe("claude-opus-5-6");
    expect(brainModelId(OWNER, "xai")).toBeUndefined();
  });
});

describe("rosterModelName", () => {
  it("names a worker's model the way people say it", () => {
    expect(rosterModelName("claude", "opus")).toBe("Opus 5.6");
    expect(rosterModelName("antigravity", "gemini-4-neon-high")).toBe("Neon 4");
    expect(rosterModelName("codex", "gpt-6.2-sol")).toBe("Sol 6.2");
    expect(rosterModelName("claude", null)).toBeUndefined();
    expect(workerModelLabel("antigravity", "gemini-4-neon-high")).toBe("Neon 4 · High");
    expect(workerModelLabel("codex", "gpt-6.2-sol", "high")).toBe("Sol 6.2 · High");
    expect(workerModelLabel("claude", "opus")).toBe("Opus 5.6");
  });
});
