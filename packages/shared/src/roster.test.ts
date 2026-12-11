import { describe, expect, it } from "vite-plus/test";
import { brainModelId, defaultRoster, inferRole, OWNER_ROSTER, parseRoster, pickModel, RosterError, rosterMarkdown, rosterModelName, rosterPicks, workerModelLabel } from "./roster.ts";

const CLAUDE_ONLY = { claude: true, codex: false, antigravity: false };
const ALL = { claude: true, codex: true, antigravity: true };
const NONE = { claude: false, codex: false, antigravity: false };

describe("defaultRoster", () => {
  it("is built from what is connected, Claude alone when nothing is", () => {
    expect(defaultRoster(CLAUDE_ONLY).models.map((m) => m.id)).toEqual(["claude:opus", "claude:fable", "claude:sonnet"]);
    expect(defaultRoster(NONE).models.map((m) => m.runtime)).toEqual(["claude", "claude", "claude"]);
    expect(defaultRoster({ claude: false, codex: true, antigravity: false }).models.map((m) => m.id)).toEqual(["codex:gpt-6.2-sol", "codex:gpt-6.2-astra"]);
    // Codex alone still writes code: the roster never leaves a role with no model at all.
    expect(pickModel(defaultRoster({ claude: false, codex: true, antigravity: false }), { claude: false, codex: true, antigravity: false }, { role: "code" })?.name).toBe("Sol 6.2");
  });
});

describe("pickModel with the owner's roster", () => {
  it("runs the dork on Neon 4 and code on Opus when everything is connected", () => {
    const picks = rosterPicks(OWNER_ROSTER, ALL);
    expect(picks.orchestrator?.name).toBe("Neon 4");
    expect(picks.code).toMatchObject({ name: "Opus 5.5", effort: "high", runtime: "claude" });
    expect(picks.review).toMatchObject({ name: "Astra 6.2", runtime: "codex" });
    expect(picks.creative?.name).toBe("Fable 5.2");
  });

  it("follows what the member pays for: Claude Code alone moves orchestration and review to Claude", () => {
    const picks = rosterPicks(OWNER_ROSTER, CLAUDE_ONLY);
    expect(picks.orchestrator?.name).toBe("Opus 5.5");
    // No review model is available: the first available model takes it.
    expect(picks.review?.name).toBe("Opus 5.5");
  });

  it("falls back when the model asked for is not available, or the roster does not use it for the task", () => {
    expect(pickModel(OWNER_ROSTER, CLAUDE_ONLY, { model: "gpt-6.2-sol", role: "review" })).toMatchObject({
      name: "Opus 5.5",
      note: expect.stringMatching(/Sol 6.2 is not available \(Codex is not connected\)/),
    });
    expect(pickModel(OWNER_ROSTER, ALL, { model: "sol", role: "code" })).toMatchObject({ name: "Opus 5.5", note: expect.stringMatching(/does not use Sol 6.2 for code/) });
    expect(pickModel(OWNER_ROSTER, ALL, { model: "claude-fable-5-2", role: "ui" })).toMatchObject({ name: "Fable 5.2", role: "ui" });
    expect(pickModel(OWNER_ROSTER, ALL, { model: "gpt-9" })).toMatchObject({ name: "Opus 5.5", note: expect.stringMatching(/gpt-9 is not in the roster/) });
  });

  it("keeps efforts to the model's levels and under the cap (no max reasoning)", () => {
    expect(pickModel(OWNER_ROSTER, ALL, { role: "code", effort: "max" })).toMatchObject({ effort: "high", note: expect.stringMatching(/over the roster's cap/) });
    expect(pickModel(OWNER_ROSTER, ALL, { role: "creative", effort: "medium" })).toMatchObject({ effort: "medium" });
    expect(pickModel({ ...OWNER_ROSTER, models: OWNER_ROSTER.models.map((m) => ({ ...m, efforts: ["max" as const] })) }, ALL, { role: "code" })?.effort).toBe("xhigh");
  });

  it("reads the task's kind from the brief when no role is given", () => {
    expect(pickModel(OWNER_ROSTER, ALL, { message: "Review PR #12 in acme/shop for security problems" })).toMatchObject({ role: "review", name: "Astra 6.2" });
    expect(pickModel(OWNER_ROSTER, ALL, { message: "Fix the login bug in acme/shop" })).toMatchObject({ role: "code", name: "Opus 5.5" });
    expect(inferRole("Polish the onboarding animation")).toBe("creative");
    expect(inferRole("Build the settings page")).toBe("ui");
  });

  it("is null when nothing in the roster is available, so the caller keeps its default", () => {
    expect(pickModel(OWNER_ROSTER, NONE, { role: "code" })).toBeNull();
    expect(rosterMarkdown(OWNER_ROSTER, NONE)).toBe("");
  });
});

describe("rosterMarkdown", () => {
  it("lists only the available models, the rules and the picks", () => {
    const md = rosterMarkdown(OWNER_ROSTER, CLAUDE_ONLY);
    expect(md).toContain("Claude writes all code");
    expect(md).toContain("**Opus 5.5**");
    expect(md).not.toContain("Sol 6.2");
    expect(md).toContain("- orchestrator: Opus 5.5 at high");
    expect(md).toContain("Never above xhigh effort.");
  });
});

describe("parseRoster", () => {
  it("keeps a well-formed roster and refuses a broken one", () => {
    expect(parseRoster(JSON.parse(JSON.stringify(OWNER_ROSTER))).models).toHaveLength(6);
    expect(() => parseRoster({ models: [{ runtime: "openai", model: "x", efforts: ["high"] }] })).toThrow(RosterError);
    expect(() => parseRoster({ models: [{ runtime: "claude", model: "opus", efforts: [] }] })).toThrow(/at least one effort/);
    expect(() =>
      parseRoster({
        models: [
          { runtime: "claude", model: "opus", efforts: ["high"] },
          { runtime: "claude", model: "opus", efforts: ["high"] },
        ],
      }),
    ).toThrow(/twice/);
    expect(parseRoster({ models: [{ runtime: "claude", model: "opus", efforts: ["high"], roles: ["code", "nope"] }] }).models[0]).toMatchObject({ name: "Opus 5.5", roles: ["code"] });
  });
});

describe("brainModelId", () => {
  it("runs a Pi dork on the first orchestrator its credential can call", () => {
    expect(brainModelId(OWNER_ROSTER, "google")).toBe("gemini-4-neon");
    // An Anthropic key cannot call Neon 4: the next orchestrator, Opus.
    expect(brainModelId(OWNER_ROSTER, "anthropic")).toBe("claude-opus-5-5");
    expect(brainModelId(OWNER_ROSTER, "xai")).toBeUndefined();
  });
});

describe("rosterModelName", () => {
  it("names a worker's model the way people say it", () => {
    expect(rosterModelName("claude", "opus")).toBe("Opus 5.5");
    expect(rosterModelName("antigravity", "gemini-4-neon-high")).toBe("Neon 4");
    expect(rosterModelName("codex", "gpt-6.2-sol")).toBe("Sol 6.2");
    expect(rosterModelName("claude", null)).toBeUndefined();
    expect(workerModelLabel("antigravity", "gemini-4-neon-high")).toBe("Neon 4 · High");
    expect(workerModelLabel("codex", "gpt-6.2-astra", "xhigh")).toBe("Astra 6.2 · Extra High");
    expect(workerModelLabel("claude", "opus")).toBe("Opus 5.5");
  });
});
