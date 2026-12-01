import { QUESTION_TOOL, questionReply } from "./questions.ts";
import { describe, expect, it } from "vite-plus/test";
import { clientEvent, type ClientEvent } from "./events.ts";
import { emptyView, fold } from "./client/fold.ts";

const base = { seq: 1, dorkId: "d", ts: 1 };

describe("unknown events", () => {
  it("fold ignores an unknown event type but still advances lastSeq", () => {
    const start = fold(emptyView(), { ...base, type: "user_message", text: "hi" });
    const unknown = { seq: 2, dorkId: "d", ts: 2, type: "from_the_future", payload: 1 } as unknown as ClientEvent;
    const next = fold(start, unknown);
    expect(next.blocks).toEqual(start.blocks);
    expect(next.state).toBe(start.state);
    expect(next.lastSeq).toBe(2);
  });
});

it("settles only the question card named by the user's reply, including on transcript replay", () => {
  const id = "688dcb56-9818-44aa-98df-54e88050b2cb";
  const other = "e9c9b645-8dd3-40a6-bde7-1ff7f8550a38";
  const questions = [{ question: "Which filter should open first?", options: [{ label: "Active" }, { label: "All" }] }];
  const event = { dorkId: "chat", ts: 1 };
  const events = [
    { ...event, seq: 1, type: "tool_use", toolId: id, name: QUESTION_TOOL, summary: "", input: { questions } },
    { ...event, seq: 2, type: "tool_use", toolId: other, name: QUESTION_TOOL, summary: "", input: { questions } },
    { ...event, seq: 3, type: "user_message", text: "A normal chat reply" },
    { ...event, seq: 4, type: "user_message", text: questionReply(other, questions, ["All"]) },
    { ...event, seq: 5, type: "user_message", text: questionReply(id, questions, []) },
  ].map((raw) => clientEvent.parse(raw));
  const pending = events.slice(0, 3).reduce(fold, emptyView());
  expect(pending.blocks.filter((b) => b.kind === "question").map((b) => b.status)).toEqual(["pending", "pending"]);
  const replayed = events.reduce(fold, emptyView());
  expect(replayed.blocks.filter((b) => b.kind === "question").map((b) => [b.id, b.status])).toEqual([
    [id, "skipped"],
    [other, "answered"],
  ]);
});
