import { describe, expect, it } from "vite-plus/test";
import { claudeModelError, claudeModelId, DEFAULT_BRAIN_MODEL, DEFAULT_CLAUDE_MODEL, KNOWN_CLAUDE_MODELS } from "./claudeModels.ts";

describe("claudeModelError", () => {
  it("accepts none, the default, every known alias and every known full id", () => {
    for (const none of [undefined, null, "", "default"]) expect(claudeModelError(none)).toBeUndefined();
    for (const c of KNOWN_CLAUDE_MODELS) {
      expect(claudeModelError(c.model)).toBeUndefined();
      expect(claudeModelError(c.resolved)).toBeUndefined();
    }
  });

  it("refuses anything else with the list to choose from", () => {
    expect(claudeModelError("gpt-6")).toMatch(/must be one of opus, fable, sonnet, haiku .*not "gpt-6"/);
    expect(claudeModelError("claude-opus-9-9")).toMatch(/not "claude-opus-9-9"/);
    expect(claudeModelError(5)).toMatch(/not number/);
    expect(claudeModelError({})).toMatch(/not object/);
  });
});

describe("claudeModelId", () => {
  it("names the full id behind an alias or an id, and nothing for the rest", () => {
    expect(claudeModelId("sonnet")).toBe("claude-sonnet-5-5");
    expect(claudeModelId("claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(claudeModelId("nope")).toBeUndefined();
    expect(claudeModelId(null)).toBeUndefined();
    expect(claudeModelId("default")).toBeUndefined();
  });

  it("makes the brain's default a known model", () => {
    expect(claudeModelId(DEFAULT_BRAIN_MODEL)).toBe(DEFAULT_BRAIN_MODEL);
  });

  it("starts dorks, workers and brains on Opus 5.5 when none is named", () => {
    expect(claudeModelId(DEFAULT_CLAUDE_MODEL)).toBe("claude-opus-5-5");
    expect(DEFAULT_BRAIN_MODEL).toBe("claude-opus-5-5");
  });
});
