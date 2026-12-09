import { QUESTION_TOOL, questionNotification, questionRequest, questionSubmission, questionTranscript } from "./questions.ts";
import { describe, expect, it } from "vite-plus/test";
import { clientEvent, type ClientEvent } from "./events.ts";
import { transcriptEvents } from "./s2Records.ts";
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

it("settles named card submissions and leaves a card open through an ordinary chat message", () => {
  const id = "688dcb56-9818-44aa-98df-54e88050b2cb";
  const other = "e9c9b645-8dd3-40a6-bde7-1ff7f8550a38";
  const latest = "0493526f-c84f-4b5c-9fbd-badd6bd17397";
  const questions = [{ question: "Which filter should open first?", options: [{ label: "Active" }, { label: "All" }] }];
  const event = { dorkId: "chat", ts: 1 };
  const submission = questionSubmission.parse({ id: other, questions: [{ ...questions[0], multiSelect: true }], answers: [["Active", "All"]] });
  const { text, response } = questionNotification(submission);
  expect(text).toContain('<dorks-event source="question" kinds="question_responded">');
  const [responded] = transcriptEvents(event.dorkId, {
    kind: "command",
    seq: 1,
    cid: "question",
    timestamp: event.ts,
    by: "question",
    body: JSON.stringify({ t: "notify", text, response }),
  });
  const events = [
    { ...event, seq: 1, type: "tool_use", toolId: id, name: QUESTION_TOOL, summary: "", input: { questions } },
    { ...event, seq: 2, type: "tool_use", toolId: other, name: QUESTION_TOOL, summary: "", input: { questions } },
    { ...event, seq: 3, type: "tool_use", toolId: latest, name: QUESTION_TOOL, summary: "", input: { questions } },
    { ...event, seq: 4, type: "user_message", text: "A coordinator message", from: { id: "coordinator", title: "Coordinator" } },
    { ...responded, seq: 5 },
    { ...event, seq: 6, type: "user_message", text: "Open the saved filter." },
    { ...event, seq: 7, type: "user_message", text: `> Skipped your questions (${id})\n\nWhich filter should open first?\nSkipped` },
  ].map((raw) => clientEvent.parse(raw));
  expect(fold(emptyView(), events[4]).blocks).toMatchObject([{ kind: "question", id: other, status: "answered" }]);
  const pending = events.slice(0, 4).reduce(fold, emptyView());
  expect(pending.blocks.filter((b) => b.kind === "question").map((b) => b.status)).toEqual(["pending", "pending", "pending"]);
  const replayed = events.reduce(fold, emptyView());
  expect(replayed.blocks.filter((b) => b.kind === "user").map((b) => b.text)).toEqual(["A coordinator message", "Open the saved filter."]);
  expect(replayed.blocks.find((b) => b.kind === "question" && b.id === other)).toMatchObject({ response: "Which filter should open first?\nActive, All" });
  expect(replayed.blocks.filter((b) => b.kind === "question").map((b) => [b.id, b.status])).toEqual([
    [id, "skipped"],
    [other, "answered"],
    [latest, "pending"],
  ]);
});

it("settles an open-ended card from older transcripts with a chat reply", () => {
  const id = "688dcb56-9818-44aa-98df-54e88050b2cb";
  const event = { dorkId: "chat", ts: 1 };
  const events = [
    { ...event, seq: 1, type: "tool_use", toolId: id, name: QUESTION_TOOL, summary: "", input: { questions: [{ question: "Where should the summary go?" }] } },
    { ...event, seq: 2, type: "user_message", text: "In the README." },
  ].map((raw) => clientEvent.parse(raw));
  expect(events.reduce(fold, emptyView()).blocks.find((b) => b.kind === "question")).toMatchObject({ id, status: "replied" });
});

it("requires options for new question cards and still reads open-ended cards from history", () => {
  const request = { questions: [{ question: "Where should the summary go?" }] };
  expect(questionRequest.safeParse(request).success).toBe(false);
  expect(questionTranscript.safeParse(request).success).toBe(true);
});

it("rejects multiple choices on a single-select card and rejects invalid choices on multi-select cards", () => {
  const id = "688dcb56-9818-44aa-98df-54e88050b2cb";
  const question = { question: "Which filters?", options: [{ label: "Active" }, { label: "All" }] };
  expect(questionSubmission.safeParse({ id, questions: [question], answers: [["Active", "All"]] }).success).toBe(false);
  for (const answers of [[["Active", "Missing"]], [["Active", "Active"]], []]) {
    expect(questionSubmission.safeParse({ id, questions: [{ ...question, multiSelect: true }], answers }).success).toBe(false);
  }
});
