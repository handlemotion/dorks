import { describe, expect, it } from "vite-plus/test";
import { BASH_OUTPUT_CHARS, childEnv, subagentArgs, subagentModel } from "../src/claude";

describe("subagent model", () => {
  it("pins Explore to Haiku and Plan to Sonnet, except under a Haiku main model", () => {
    const [flag, json] = subagentArgs("opus");
    expect(flag).toBe("--agents");
    const agents = JSON.parse(json!);
    expect(agents.Explore).toMatchObject({ model: "haiku", tools: ["Read", "Grep", "Glob", "Bash"] });
    expect(agents.Plan.model).toBe("sonnet");
    expect(subagentArgs("haiku")).toEqual([]);
  });

  it("puts subagents on Sonnet under an Opus or Fable main model, unless the owner chose", () => {
    const env = childEnv({ PATH: "/bin" }, {}, undefined, null, "opus");
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("sonnet");
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE).toBeUndefined();
    expect(subagentModel("claude-opus-5-5")).toBe("sonnet");
    expect(subagentModel("fable")).toBe("sonnet");
    for (const m of ["sonnet", "haiku", undefined, "gpt-6.2-sol"]) expect(childEnv({ PATH: "/bin" }, {}, undefined, null, m).CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined();
    expect(childEnv({ PATH: "/bin" }, { CLAUDE_CODE_SUBAGENT_MODEL: "haiku" }, undefined, null, "opus").CLAUDE_CODE_SUBAGENT_MODEL).toBe("haiku");
  });
});

describe("command output cap", () => {
  it("caps what a command's output puts in the agent's context, unless the owner set their own", () => {
    expect(childEnv({ PATH: "/bin" }, {}).BASH_MAX_OUTPUT_LENGTH).toBe(String(BASH_OUTPUT_CHARS));
    expect(childEnv({ PATH: "/bin", BASH_MAX_OUTPUT_LENGTH: "50000" }, {}).BASH_MAX_OUTPUT_LENGTH).toBe("50000");
    expect(childEnv({ PATH: "/bin" }, { BASH_MAX_OUTPUT_LENGTH: "8000" }).BASH_MAX_OUTPUT_LENGTH).toBe("8000");
  });
});
