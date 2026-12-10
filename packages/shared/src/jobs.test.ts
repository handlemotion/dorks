import { describe, expect, it } from "vite-plus/test";
import { automationDefinition, automationInput } from "./automations.ts";
import { clientEvent } from "./events.ts";
import { emptyView, fold } from "./client/fold.ts";

const daily = { kind: "schedule", every: "day", time: "09:00", timezone: "UTC" } as const;

describe("routines", () => {
  it("a suggested routine is a pending card until the owner decides, then says how it ended", () => {
    let v = emptyView();
    const ev = (e: Record<string, unknown>, seq: number) => clientEvent.parse({ ...e, seq, dorkId: "d", ts: 5 });
    v = fold(v, ev({ type: "routine_suggested", routineId: "r1", name: "Morning reminder", when: "every day at 08:00 (UTC)", instructions: "Remind." }, 1));
    expect(v.blocks).toEqual([{ kind: "routine", id: "r1", routineId: "r1", name: "Morning reminder", when: "every day at 08:00 (UTC)", instructions: "Remind.", status: "pending", at: 5 }]);
    v = fold(v, ev({ type: "routine_decision", routineId: "r1", name: "Morning reminder", outcome: "added" }, 2));
    expect(v.blocks[0]).toMatchObject({ kind: "routine", status: "added" });
    // A decided card stays decided.
    v = fold(v, ev({ type: "routine_decision", routineId: "r1", name: "Morning reminder", outcome: "dismissed" }, 3));
    expect(v.blocks[0]).toMatchObject({ status: "added" });
  });
  it("a job's notice folds to a plain line, not a PR digest", () => {
    const e = clientEvent.parse({ type: "notify", kinds: [], prs: [], source: "job", text: 'Created the standing job "Check"', seq: 3, dorkId: "d", ts: 0 });
    expect(fold(emptyView(), e).blocks).toEqual([{ kind: "notice", id: "n3", level: "info", text: 'Created the standing job "Check"' }]);
  });
  it("a schedule needs a repository unless the automation has a dork", () => {
    const base = { name: "Check", instructions: "Look.", triggers: [daily] };
    expect(automationInput.safeParse(base).success).toBe(false);
    expect(automationDefinition.safeParse(base).success).toBe(false);
    expect(automationDefinition.parse({ ...base, dorkId: "d1" }).dorkId).toBe("d1");
    expect(automationDefinition.parse({ ...base, triggers: [{ ...daily, repo: "acme/app" }] }).dorkId).toBe(null);
  });
});
