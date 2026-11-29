import { dorkState, type DorkState } from "@dorks/shared";
import { describe, expect, it } from "vite-plus/test";
import { reduce, type Ctx, type Input, type Effect } from "../src/machine";

const STATES = dorkState.options as DorkState[];
const INPUTS: Input["t"][] = [
  "start",
  "user_message",
  "notify",
  "agent_ready",
  "turn_idle",
  "turn_started",
  "sleep_due",
  "paused",
  "bridge_lost",
  "agent_exited",
  "op_failed",
  "watchdog",
  "archive",
  "unarchive",
  "interrupt",
  "wake",
  "sleep",
  "reconnect",
];
const ctx = (state: DorkState, o: Partial<Ctx> = {}): Ctx => ({ state, archived: false, hasBox: true, queued: false, ...o });
const run = (c: Ctx, t: Input["t"]) => reduce(c, { t } as Input);

describe("machine: spec behaviours", () => {
  it("message wakes a sleeping dork; delivers once ready", () => {
    expect(run(ctx("sleeping"), "user_message")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
    expect(run(ctx("waking", { queued: true }), "agent_ready")).toMatchObject({ state: "working", effects: expect.arrayContaining(["deliver_outbox", "cancel_watchdog"]) });
  });
  it("idle after a turn arms the sleep timer; sleep_due pauses; paused sleeps", () => {
    expect(run(ctx("working"), "turn_idle")).toMatchObject({ state: "idle", effects: ["arm_sleep"] });
    expect(run(ctx("idle"), "sleep_due").effects).toEqual(["pause_box"]);
    expect(run(ctx("idle"), "paused").state).toBe("sleeping");
  });
  it("reconnecting an idle Codex dork keeps the box awake until sign-in finishes", () => {
    expect(run(ctx("idle"), "reconnect")).toMatchObject({ state: "waking", effects: ["cancel_sleep", "arm_watchdog"] });
    expect(run(ctx("waking"), "agent_ready")).toMatchObject({ state: "idle", effects: expect.arrayContaining(["cancel_watchdog", "arm_sleep"]) });
    expect(run(ctx("working"), "reconnect")).toMatchObject({ state: "working", effects: [] });
  });
  it("a new message cancels the sleep timer and any pause in progress", () => {
    expect(run(ctx("idle"), "user_message")).toMatchObject({ state: "working", effects: ["cancel_sleep", "cancel_pause", "deliver_outbox"] });
  });
  it("a turn the agent starts itself makes an idle dork working, so notifications wait for its end and the box stays up", () => {
    expect(run(ctx("idle"), "turn_started")).toMatchObject({ state: "working", effects: ["cancel_sleep", "cancel_pause"] });
    expect(run(ctx("working"), "turn_started")).toMatchObject({ state: "working", effects: [] });
    expect(run(ctx("idle", { archived: true }), "turn_started")).toMatchObject({ state: "idle", effects: [] });
    expect(run(ctx("working", { queued: true, notifyHeld: true }), "turn_idle").effects).toContain("release_notify");
  });
  it("mid-turn messages steer without changing state", () => {
    expect(run(ctx("working"), "user_message")).toMatchObject({ state: "working", effects: ["deliver_outbox"] });
  });
  it("does not go idle while a message is in flight", () => {
    expect(run(ctx("working", { queued: true }), "turn_idle")).toMatchObject({ state: "working", effects: ["deliver_outbox"] });
  });
  it("sleep_due is ignored with a pending message", () => {
    expect(run(ctx("idle", { queued: true }), "sleep_due").effects).toEqual([]);
  });
  it("notify: wakes a sleeping dork or one in error like a message, delivers when idle, holds while working", () => {
    expect(run(ctx("sleeping"), "notify")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
    expect(run(ctx("error"), "notify")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
    expect(run(ctx("error", { hasBox: false }), "notify")).toMatchObject({ state: "creating", effects: ["create_box", "arm_watchdog"] });
    expect(run(ctx("idle"), "notify")).toMatchObject({ state: "working", effects: ["cancel_sleep", "cancel_pause", "deliver_outbox"] });
    expect(run(ctx("working"), "notify")).toMatchObject({ state: "working", effects: [] }); // never delivered mid-turn
    expect(run(ctx("creating"), "notify").effects).toEqual([]);
    expect(run(ctx("waking"), "notify").effects).toEqual([]); // delivered on ready
  });
  it("notify is refused for an archived dork in every state", () => {
    for (const s of STATES) expect(run(ctx(s, { archived: true }), "notify").rejected).toBe("archived");
  });
  it("turn_idle releases a held notify and keeps the dork working; with a user message ahead of it, it waits another turn", () => {
    expect(run(ctx("working", { queued: true, notifyHeld: true }), "turn_idle")).toMatchObject({ state: "working", effects: ["release_notify", "deliver_outbox"] });
    // a user message is ahead: the caller reports notifyHeld false until it is acked
    expect(run(ctx("working", { queued: true, notifyHeld: false }), "turn_idle")).toMatchObject({ state: "working", effects: ["deliver_outbox"] });
  });
  it("turn_idle releases a queued message unless something is in flight; the owner's message goes before a held notify", () => {
    expect(run(ctx("working", { waiting: true }), "turn_idle")).toMatchObject({ state: "working", effects: ["release_queue", "deliver_outbox"] });
    expect(run(ctx("working", { waiting: true, queued: true }), "turn_idle")).toMatchObject({ state: "working", effects: ["deliver_outbox"] });
    expect(run(ctx("working", { waiting: true, queued: true, notifyHeld: true }), "turn_idle")).toMatchObject({ state: "working", effects: ["release_queue", "deliver_outbox"] });
    expect(run(ctx("working", { waiting: true, archived: true }), "turn_idle")).toMatchObject({ state: "idle", effects: ["pause_box"] });
  });
  it("a notify queued while the box was down is delivered, and released, once the agent is ready", () => {
    expect(run(ctx("waking", { queued: true }), "agent_ready")).toMatchObject({ state: "working", effects: expect.arrayContaining(["deliver_outbox"]) });
    expect(run(ctx("waking", { queued: true }), "agent_ready").effects).not.toContain("release_notify");
    expect(run(ctx("waking", { queued: true, notifyHeld: true }), "agent_ready").effects).toEqual(["cancel_watchdog", "release_notify", "deliver_outbox"]);
  });
  it("archive pauses immediately (interrupting a running turn); unarchive never wakes", () => {
    expect(run(ctx("working"), "archive")).toMatchObject({ archived: true, effects: ["interrupt_agent", "pause_box"] });
    expect(run(ctx("idle"), "archive").effects).toEqual(["cancel_sleep", "pause_box"]);
    const u = run(ctx("sleeping", { archived: true }), "unarchive");
    expect(u).toMatchObject({ state: "sleeping", archived: false, effects: [] });
  });
  it("archived dorks refuse messages in every state", () => {
    for (const s of STATES) expect(run(ctx(s, { archived: true }), "user_message").rejected).toBe("archived");
  });
  it("archive during creation pauses once the agent is ready", () => {
    const a = run(ctx("creating", { hasBox: false }), "archive");
    expect(a).toMatchObject({ state: "creating", archived: true });
    expect(reduce(ctx("creating", { archived: true }), { t: "agent_ready" }).effects).toContain("pause_box");
  });
  it("wake brings a sleeping or failed dork up with no message, and it lands idle; sleep (Stop session) pauses an idle one now and stops a working one first", () => {
    expect(run(ctx("sleeping"), "wake")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
    expect(run(ctx("error", { hasBox: false }), "wake")).toMatchObject({ state: "creating", effects: ["create_box", "arm_watchdog"] });
    expect(run(ctx("waking"), "agent_ready")).toMatchObject({ state: "idle", effects: ["cancel_watchdog", "arm_sleep"] });
    expect(run(ctx("sleeping", { archived: true }), "wake").rejected).toBe("archived");
    for (const s of ["idle", "working", "waking", "creating"] as const) expect(run(ctx(s), "wake")).toMatchObject({ state: s, effects: [] });
    expect(run(ctx("idle"), "sleep").effects).toEqual(["cancel_sleep", "pause_box"]);
    expect(run(ctx("idle", { queued: true }), "sleep").effects).toEqual([]);
    expect(run(ctx("working"), "sleep")).toMatchObject({ state: "working", effects: ["interrupt_agent", "pause_box"] });
    expect(run(ctx("working"), "paused").state).toBe("sleeping");
    expect(run(ctx("idle", { archived: true }), "sleep").effects).toEqual([]);
  });
  it("error: the next message retries (wake if a box exists, else create)", () => {
    expect(run(ctx("error"), "user_message")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
    expect(run(ctx("error", { hasBox: false }), "user_message")).toMatchObject({ state: "creating", effects: ["create_box", "arm_watchdog"] });
  });
  it("failures and watchdog send awake states to error and stop timers", () => {
    for (const s of ["creating", "waking", "working", "idle"] as DorkState[])
      for (const t of ["op_failed", "watchdog", "agent_exited"] as const) {
        const r = run(ctx(s), t);
        expect(r.state).toBe("error");
        expect(r.effects).toEqual(expect.arrayContaining(["cancel_sleep", "cancel_watchdog"]));
      }
  });
  it("entering error with a box pauses it (no leaked billing); without a box there is nothing to pause", () => {
    for (const s of ["creating", "waking", "working", "idle"] as DorkState[])
      for (const t of ["op_failed", "watchdog", "agent_exited"] as const) {
        expect(run(ctx(s), t).effects).toContain("pause_box");
        expect(run(ctx(s, { hasBox: false }), t).effects).not.toContain("pause_box");
      }
  });
  it("error -> pause lands -> sleeping; the next message wakes it", () => {
    const paused = run(ctx("error"), "paused");
    expect(paused.state).toBe("sleeping");
    expect(run(ctx(paused.state), "user_message")).toMatchObject({ state: "waking", effects: ["resume_box", "arm_watchdog"] });
  });
  it("a failure while already in error does not pause again", () => {
    for (const t of ["op_failed", "watchdog", "agent_exited"] as const) expect(run(ctx("error"), t).effects).toEqual([]);
  });
  it("a lost bridge in an awake state arms the watchdog; asleep it is expected", () => {
    expect(run(ctx("working"), "bridge_lost").effects).toEqual(["arm_watchdog"]);
    expect(run(ctx("sleeping"), "bridge_lost").effects).toEqual([]);
  });
  it("start only creates when new", () => {
    expect(run(ctx("creating", { hasBox: false }), "start").effects).toEqual(["create_box", "arm_watchdog"]);
    expect(run(ctx("idle"), "start").effects).toEqual([]);
  });
});

function expectInvariants(prev: Ctx, t: Input["t"], r: ReturnType<typeof reduce>) {
  const fx: Effect[] = r.effects;
  if (prev.archived && (t === "user_message" || t === "notify")) expect(r.rejected).toBe("archived");
  if (fx.includes("resume_box")) expect(["sleeping", "error"]).toContain(prev.state);
  if (fx.includes("create_box")) expect(prev.hasBox).toBe(false);
  if (r.state === "error" && prev.state !== "error") expect(fx.includes("pause_box")).toBe(prev.hasBox); // never leave a box running under `error`
  if (t === "unarchive") expect(fx).toEqual([]); // never wakes
  if (r.state === "sleeping") expect(fx.includes("deliver_outbox")).toBe(false);
  if (t === "notify" && prev.state === "working") expect(fx).toEqual([]); // a notify never lands mid-turn
  if (prev.archived && fx.includes("resume_box")) throw new Error("archived dork woke");
}

describe("machine: totality + invariants", () => {
  it("every state x input x flag combination keeps the invariants", () => {
    for (const s of STATES)
      for (const t of INPUTS)
        for (const archived of [false, true])
          for (const hasBox of [false, true])
            for (const queued of [false, true])
              for (const notifyHeld of [false, true]) {
                const c = { state: s, archived, hasBox, queued, notifyHeld };
                expectInvariants(c, t, run(c, t));
              }
  });

  it("fuzz: random event sequences keep the invariants", () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (let run_ = 0; run_ < 300; run_++) {
      let c: Ctx = { state: "creating", archived: false, hasBox: false, queued: false };
      let outbox = 0;
      for (let step = 0; step < 40; step++) {
        const t = INPUTS[Math.floor(rnd() * INPUTS.length)];
        const prev = c;
        const r = reduce(c, { t } as Input);
        if ((t === "user_message" || t === "notify") && !r.rejected) outbox++;
        const fx: Effect[] = r.effects;
        expectInvariants(prev, t, r);
        // simulate driver bookkeeping
        const hasBox = prev.hasBox || fx.includes("create_box");
        if (fx.includes("deliver_outbox") && rnd() < 0.8) outbox = 0; // acked
        c = { state: r.state, archived: r.archived, hasBox, queued: outbox > 0 };
      }
    }
  });
});
