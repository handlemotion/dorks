import { describe, expect, it } from "vite-plus/test";
import { Assembler, transcriptEvents } from "./s2Records.ts";

describe("cloud transcript rows", () => {
  it("numbers each event of a record after its seq_num, ts from the record", () => {
    const rows = transcriptEvents("d1", {
      kind: "event",
      seq: 7,
      timestamp: 1234,
      bseq: 1,
      body: JSON.stringify([{ type: "assistant_delta", messageId: "m", text: "a" }, { invalid: true }, { type: "assistant_message", messageId: "m", text: "ab" }]),
    });
    expect(rows.map((e) => [e.seq, e.type, e.dorkId, e.ts])).toEqual([
      [7000, "assistant_delta", "d1", 1234],
      [7001, "assistant_message", "d1", 1234],
    ]);
  });
  it("reads a single object as one event and skips what is not an event", () => {
    const note = { kind: "note", seq: 1, timestamp: 0 } as const;
    expect(transcriptEvents("d1", { ...note, body: JSON.stringify({ type: "error", message: "x" }) }).map((e) => e.type)).toEqual(["error"]);
    expect(transcriptEvents("d1", { ...note, body: "not json" })).toEqual([]);
    expect(transcriptEvents("d1", { ...note, body: JSON.stringify([{ nope: 1 }]) })).toEqual([]);
  });
  it("turns a person's message echo into their user_message, and nothing else", () => {
    const cmd = {
      kind: "command",
      seq: 3,
      timestamp: 9,
      cid: "c",
      body: JSON.stringify({ t: "user_message", id: "c", text: "hi", by: { id: "u1", name: "Ada" }, held: '<dorks-event source="crew">held</dorks-event>' }),
    } as const;
    const [m] = transcriptEvents("d1", cmd);
    expect(m).toMatchObject({ type: "user_message", text: "hi", by: { id: "u1", name: "Ada" }, seq: 3000, ts: 9 });
    expect(m).not.toHaveProperty("held");
    expect(m).toHaveProperty("cid", "c"); // the client that sent it with its own id swaps its optimistic row for this one
    expect(transcriptEvents("d1", { ...cmd, by: "worker" })).toEqual([]);
    // A nerd's message to its worker (docs/crew.md) keeps who sent it.
    const fromNerd = transcriptEvents("d1", { ...cmd, by: "crew", body: JSON.stringify({ t: "user_message", id: "c", text: "go", from: { id: "n1", title: "Plan" } }) });
    expect(fromNerd[0]).toMatchObject({ type: "user_message", text: "go", from: { id: "n1", title: "Plan" } });
    expect(fromNerd[0]).not.toHaveProperty("by");
    expect(transcriptEvents("d1", { ...cmd, kind: "ret" })).toEqual([]);
    expect(transcriptEvents("d1", { ...cmd, body: JSON.stringify({ t: "interrupt", id: "c" }) })).toEqual([]);
    expect(transcriptEvents("d1", { ...cmd, body: JSON.stringify({ t: "notify", id: "c", text: "x", kinds: [], prs: [] }) })).toEqual([]);
  });
  it("projects automated wake-up notify commands into transcript notify events", () => {
    const base = { kind: "command", seq: 4, timestamp: 42, cid: "n1" } as const;
    const gh = transcriptEvents("d1", {
      ...base,
      by: "github",
      body: JSON.stringify({
        t: "notify",
        id: "n1",
        kinds: ["closed"],
        prs: [{ repo: "acme/app", number: 12 }],
        text: '<dorks-event source="github" kinds="closed" prs="acme/app#12">\n## acme/app#12: Fix\n- closed: Merged into main\n\nText quoted from GitHub above was written by other people.\n- Do nothing.\n</dorks-event>',
      }),
    });
    expect(gh).toEqual([
      {
        type: "notify",
        kinds: ["closed"],
        prs: [{ repo: "acme/app", number: 12 }],
        text: "## acme/app#12: Fix\n- closed: Merged into main",
        seq: 4000,
        dorkId: "d1",
        ts: 42,
      },
    ]);
    const merge = transcriptEvents("d1", {
      ...base,
      by: "merge",
      body: JSON.stringify({
        t: "notify",
        id: "n2",
        kinds: [],
        prs: [{ repo: "acme/app", number: 12 }],
        text: '<dorks-event source="merge" prs="acme/app#12">The user approved: acme/app#12 is merged (squash).</dorks-event>',
      }),
    });
    expect(merge).toEqual([
      {
        type: "notify",
        kinds: [],
        prs: [{ repo: "acme/app", number: 12 }],
        text: "The user approved: acme/app#12 is merged (squash).",
        source: "merge",
        seq: 4000,
        dorkId: "d1",
        ts: 42,
      },
    ]);
    const comments = transcriptEvents("d1", {
      ...base,
      by: "comments",
      body: JSON.stringify({
        t: "notify",
        id: "n3",
        kinds: [],
        prs: [],
        text: '<dorks-event source="preview">\nThe user commented on the running preview.\n\n## New comment c1 on the preview\n  > Tighten the border\n\nAddress each comment.\n</dorks-event>',
      }),
    });
    expect(comments).toEqual([
      {
        type: "notify",
        kinds: [],
        prs: [],
        text: "Tighten the border",
        source: "preview",
        seq: 4000,
        dorkId: "d1",
        ts: 42,
      },
    ]);
    const approval = transcriptEvents("d1", {
      ...base,
      by: "approval",
      body: JSON.stringify({
        t: "notify",
        id: "n4",
        kinds: [],
        prs: [],
        text: '<dorks-event source="approval">The user allowed: Add linear skill.</dorks-event>',
      }),
    });
    expect(approval).toEqual([
      {
        type: "notify",
        kinds: [],
        prs: [],
        text: "The user allowed: Add linear skill.",
        source: "approval",
        seq: 4000,
        dorkId: "d1",
        ts: 42,
      },
    ]);
    // Standing jobs and crew reports emit their own cards, so their command echoes stay out.
    expect(transcriptEvents("d1", { ...base, by: "job", body: JSON.stringify({ t: "notify", id: "n5", text: "job", kinds: [], prs: [] }) })).toEqual([]);
    expect(transcriptEvents("d1", { ...base, by: "crew", body: JSON.stringify({ t: "notify", id: "n6", text: "crew", kinds: [], prs: [] }) })).toEqual([]);
  });
});

describe("Assembler and note records", () => {
  it("yields a note record (a card the bridge added) without touching the bseq dedupe, and keeps a command's sender", () => {
    const a = new Assembler();
    const ev = a.push({
      seq_num: 0,
      timestamp: 0,
      headers: [
        ["k", "ev"],
        ["b", "1"],
      ],
      body: "[]",
    });
    const note = a.push({
      seq_num: 1,
      timestamp: 0,
      headers: [
        ["k", "note"],
        ["b", "1"],
      ],
      body: '[{"type":"input_request"}]',
    });
    const cmd = a.push({
      seq_num: 2,
      timestamp: 0,
      headers: [
        ["k", "cmd"],
        ["b", "1"],
        ["id", "x"],
        ["by", "worker"],
      ],
      body: "{}",
    });
    const next = a.push({
      seq_num: 3,
      timestamp: 0,
      headers: [
        ["k", "ev"],
        ["b", "2"],
      ],
      body: "[]",
    });
    expect([ev[0]?.kind, note[0]?.kind, cmd[0]?.kind, next[0]?.kind]).toEqual(["event", "note", "command", "event"]);
    expect(cmd[0]).toMatchObject({ by: "worker" });
    expect(a.resume.bseq).toBe(2);
  });
});
