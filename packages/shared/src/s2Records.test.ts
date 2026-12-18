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
      body: JSON.stringify({ t: "user_message", id: "c", text: "hi", by: { id: "u1", name: "Ada" }, held: "<dorks-event source=\"crew\">held</dorks-event>" }),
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
