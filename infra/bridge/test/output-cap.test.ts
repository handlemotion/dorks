import { describe, expect, it } from "vite-plus/test";
import { BASH_OUTPUT_CHARS, childEnv } from "../src/claude";

describe("command output cap", () => {
  it("caps what a command's output puts in the agent's context, unless the owner set their own", () => {
    expect(childEnv({ PATH: "/bin" }, {}).BASH_MAX_OUTPUT_LENGTH).toBe(String(BASH_OUTPUT_CHARS));
    expect(childEnv({ PATH: "/bin", BASH_MAX_OUTPUT_LENGTH: "50000" }, {}).BASH_MAX_OUTPUT_LENGTH).toBe("50000");
    expect(childEnv({ PATH: "/bin" }, { BASH_MAX_OUTPUT_LENGTH: "8000" }).BASH_MAX_OUTPUT_LENGTH).toBe("8000");
  });
});
