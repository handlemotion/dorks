import { describe, expect, it } from "vite-plus/test";
import { fromBridge } from "./bridge.ts";
import { renderCrew, type CrewDork } from "./crew.ts";
import { turnDeath, turnDiedMessage } from "./turnDeath.ts";

describe("a turn that died", () => {
  it("is read by its coordinator in dork_list: an error with its reason, never a settled sleep", () => {
    const worker: CrewDork = {
      id: "w1",
      title: "Fix the login test",
      mode: "code",
      role: "worker",
      state: "error",
      settled: true,
      error: turnDiedMessage({ cause: "out_of_memory", kind: "typecheck", attempts: 2 }),
      archived: false,
      repo: "acme/app",
      branch: "agent/fix",
      parentId: "n1",
      lastActivityAt: 0,
    };
    const text = renderCrew({ tool: "dork_list", dorks: [worker] }, 60_000);
    expect(text).toContain("error, settled");
    expect(text).toContain("stopped with an error: The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.");
    // a worker that is not failed says nothing of an old error
    expect(renderCrew({ tool: "dork_list", dorks: [{ ...worker, state: "working", settled: false }] }, 60_000)).not.toContain("stopped with an error");
  });

  it("travels in the bridge's frames, and an older Worker's frames without it still parse", () => {
    const death = { cause: "machine_restarted", attempts: 1 } as const;
    expect(fromBridge.parse({ t: "agent_exited", code: null, stderrTail: "", signal: "SIGKILL", death })).toMatchObject({ signal: "SIGKILL", death });
    expect(fromBridge.parse({ t: "agent_exited", code: 3, stderrTail: "boom" })).toEqual({ t: "agent_exited", code: 3, stderrTail: "boom" });
    expect(fromBridge.parse({ t: "turn_recovered", death, attempt: 2, max: 2, grewToGB: 8 })).toMatchObject({ attempt: 2, grewToGB: 8 });
    expect(turnDeath.safeParse({ cause: "gremlins", attempts: 0 }).success).toBe(false);
  });
});
