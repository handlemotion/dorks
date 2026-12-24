import { describe, expect, it } from "vite-plus/test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, Harness, MemoryStorage, type EntryRecord } from "@earendil-works/pi-durable";
import type { WebSearchSource } from "agents/websearch";
import { fakeFetch, fakeRepo, fakeSearch } from "../../src/runtime/brainFixtures";
import { brainExtensions, type ResearchEvent } from "../../src/runtime/brainTools";

type Msg = { role: string; content: unknown };
const textOf = (c: unknown) => (typeof c === "string" ? c : JSON.stringify(c));

function isResearcher(context: { systemPrompt?: string; messages: readonly Msg[] }) {
  return (context.systemPrompt ?? "").includes("You are a research subagent") || JSON.stringify(context.messages.filter((m) => m.role === "system")).includes("You are a research subagent");
}

async function openBrain(opts: {
  storage?: MemoryStorage;
  researchTimeoutMs?: number;
  events?: ResearchEvent[];
  search?: WebSearchSource;
  onResearcher: (messages: readonly Msg[], turn: number) => ReturnType<typeof fauxAssistantMessage>;
  onRoot?: (messages: readonly Msg[]) => ReturnType<typeof fauxAssistantMessage>;
}) {
  const storage = opts.storage ?? new MemoryStorage();
  const events = opts.events ?? [];
  let researcherTurns = 0;
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "m", contextWindow: 128_000 }] });
  faux.setResponses(
    Array.from({ length: 100 }, () => (context: { systemPrompt?: string; messages: readonly Msg[] }) => {
      const messages = context.messages;
      if (isResearcher(context)) return opts.onResearcher(messages, ++researcherTurns);
      if (opts.onRoot) return opts.onRoot(messages);
      const last = messages.at(-1)!;
      if (last.role === "toolResult") return fauxAssistantMessage("Result: " + textOf(last.content));
      return fauxAssistantMessage(
        [fauxText("Checking now."), fauxToolCall("codemode", { code: 'const r = await tools.research({ goal: "Check Amazon MX voice kits", turns: 4 }); text(JSON.stringify(r))' })],
        {
          stopReason: "toolUse",
        },
      );
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const sandbox = new CodemodeSandbox();
  const { extensions } = brainExtensions({
    preamble: () => "You are a helpful dork.",
    web: { fetch: fakeFetch, search: opts.search ?? fakeSearch },
    repo: fakeRepo,
    crew: async () => ({}),
    saveArtifact: async () => ({ id: "a1" }),
    sandbox,
    researchTimeoutMs: opts.researchTimeoutMs,
    onResearchEvent: (e) => events.push(e),
  } as never);
  for (const ext of extensions) registry.install(ext);
  const harness = await Harness.open(storage, { models, registry, onReport: (r) => console.error("TEST REPORT:", r.kind, r.error) }, ctx);
  const root = await harness.root(ctx, { agent: { model: { provider: "scripted", modelId: "m" }, maxTurns: 10 } });
  const entries = async () => [...(await root.entries({}, 1000, undefined, ctx)).items].sort((a, b) => Number(a.id) - Number(b.id)) as EntryRecord[];
  return {
    storage,
    harness,
    root,
    entries,
    events,
    close: async () => {
      await harness.close(ctx);
      await sandbox.close();
    },
  };
}

describe("durable research tasks", () => {
  it("parks the research task with a durable deadline instead of holding a running process, and emits start/done telemetry", async () => {
    let release!: () => void;
    let entered!: () => void;
    const childSearching = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    const events: ResearchEvent[] = [];

    const gatedSearch: WebSearchSource = {
      async search(input, opts) {
        entered();
        await gate;
        return fakeSearch.search(input, opts);
      },
    };

    const b = await openBrain({
      events,
      search: gatedSearch,
      researchTimeoutMs: 60_000,
      onResearcher: (_messages, turn) => {
        if (turn === 1) {
          return fauxAssistantMessage([fauxToolCall("codemode", { code: 'await tools.web_search({ query: "ESP32-S3-BOX-3 amazon mx" }); text("ok")' })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage("ESP32-S3-BOX-3 is 1,499 MXN on Amazon MX with 6 MSI.");
      },
    });
    try {
      const sub = await b.root.submit({ type: "input", content: "Check Amazon MX voice kits" }, ctx);
      await childSearching;
      await new Promise((r) => setTimeout(r, 30));
      const inspection = await b.harness.inspect(ctx);
      const researchTask = inspection.tasks.find((t) => JSON.stringify(t.record.input).includes('"research"'));
      expect(researchTask).toBeDefined();
      expect(researchTask!.state.kind).toBe("sleeping");
      if (researchTask!.state.kind === "sleeping") {
        expect(typeof researchTask!.state.until).toBe("number");
      }

      release();
      const settled = await sub.wait(ctx);
      expect(settled.status).toBe("done");
      expect(events.map((e) => e.phase)).toEqual(["started", "settled"]);
      const done = events[1]!;
      expect(done.phase === "settled" && done.outcome).toBe("done");
    } finally {
      release();
      await b.close();
    }
  });

  it("times out durably at the deadline, aborts the child, preserves partial progress, and emits timeout telemetry", async () => {
    const events: ResearchEvent[] = [];
    let searchCalls = 0;
    const slowSearch: WebSearchSource = {
      async search(input, opts) {
        searchCalls++;
        if (searchCalls === 1) return fakeSearch.search(input, opts);
        // Simulate a slow/hung second lookup that outlives the research deadline.
        await new Promise((r) => setTimeout(r, 5_000));
        return fakeSearch.search(input, opts);
      },
    };
    const b = await openBrain({
      events,
      search: slowSearch,
      researchTimeoutMs: 300,
      onResearcher: (_messages, turn) => {
        if (turn === 1) {
          return fauxAssistantMessage(
            [fauxText("Found ReSpeaker Lite at 890 MXN."), fauxToolCall("codemode", { code: 'await tools.web_search({ query: "ReSpeaker Lite amazon mx" }); text("first")' })],
            {
              stopReason: "toolUse",
            },
          );
        }
        return fauxAssistantMessage([fauxToolCall("codemode", { code: 'await tools.web_search({ query: "ESP32-S3-BOX-3 amazon mx" }); text("second")' })], {
          stopReason: "toolUse",
        });
      },
    });
    try {
      const sub = await b.root.submit({ type: "input", content: "Check Amazon MX voice kits" }, ctx);
      const settled = await sub.wait(ctx);
      expect(settled.status).toBe("done");

      const timeoutEvent = events.find((e) => e.phase === "settled");
      expect(timeoutEvent).toBeDefined();
      if (timeoutEvent?.phase === "settled") {
        expect(timeoutEvent.outcome).toBe("timeout");
        expect(timeoutEvent.turns).toBeGreaterThanOrEqual(1);
        expect(timeoutEvent.toolCalls).toBeGreaterThanOrEqual(1);
        expect(timeoutEvent.durationMs).toBeGreaterThanOrEqual(250);
      }

      const all = await b.entries();
      const toolResult = all.find((e) => e.model?.[0]?.role === "toolResult");
      const content = toolResult?.model?.[0]?.content as { type?: string; text?: string }[] | undefined;
      const payload = JSON.parse(content?.at(-1)?.text ?? "{}") as { done?: boolean; timedOut?: boolean; report?: string; turns?: number; toolCalls?: number };
      expect(payload.done).toBe(false);
      expect(payload.timedOut).toBe(true);
      expect(payload.turns).toBeGreaterThanOrEqual(1);
      expect(payload.toolCalls).toBeGreaterThanOrEqual(1);
      expect(payload.report).toContain("Found ReSpeaker Lite at 890 MXN.");
    } finally {
      await b.close();
    }
  });

  it("survives a harness restart (DO eviction) while parked without resetting its deadline or losing the child", async () => {
    const rawStorage = new MemoryStorage();
    // Simulate DO SQLite surviving a process restart: closing Harness #1 does not close the underlying storage.
    const persistent = new Proxy(rawStorage, {
      get(target, prop, receiver) {
        if (prop === "close") return async () => {};
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const events: ResearchEvent[] = [];
    let entered!: () => void;
    const childSearching = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));

    const first = await openBrain({
      storage: persistent,
      events,
      researchTimeoutMs: 60_000,
      search: {
        async search(input, opts) {
          entered();
          await gate;
          return fakeSearch.search(input, opts);
        },
      },
      onResearcher: (_messages, turn) =>
        turn === 1
          ? fauxAssistantMessage([fauxToolCall("codemode", { code: 'await tools.web_search({ query: "ESP32-S3-BOX-3" }); text("ok")' })], { stopReason: "toolUse" })
          : fauxAssistantMessage("ESP32-S3-BOX-3 available."),
    });

    await first.root.submit({ type: "input", content: "Check Amazon MX voice kits" }, ctx);
    await childSearching;
    await new Promise((r) => setTimeout(r, 30));
    const before = (await first.harness.inspect(ctx)).tasks.find((t) => JSON.stringify(t.record.input).includes('"research"'));
    expect(before?.state.kind).toBe("sleeping");
    const originalUntil = before?.state.kind === "sleeping" ? before.state.until : undefined;
    expect(typeof originalUntil).toBe("number");

    // Simulate DO eviction: close Harness #1 cleanly while the child search is in flight.
    release();
    await first.close();

    // Reopen Harness #2 on the exact same storage: research stays parked with the original deadline and completes.
    const second = await openBrain({
      storage: persistent,
      events,
      researchTimeoutMs: 60_000,
      onResearcher: () => fauxAssistantMessage("ESP32-S3-BOX-3 is 1,499 MXN on Amazon MX."),
    });
    try {
      await second.harness.waitForIdle(ctx);
      const settled = events.find((e) => e.phase === "settled");
      expect(settled).toBeDefined();
      if (settled?.phase === "settled") {
        expect(settled.outcome).toBe("done");
        expect(settled.deadlineAt).toBe(originalUntil);
      }
      const all = await second.entries();
      const last = all.at(-1)?.model?.[0];
      expect(textOf(last?.content)).toContain("ESP32-S3-BOX-3 is 1,499 MXN on Amazon MX.");
    } finally {
      await second.close();
    }
  });

  it("aborts the child conversation cleanly when the parent turn is stopped while research is parked", async () => {
    let entered!: () => void;
    const childSearching = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const events: ResearchEvent[] = [];

    const b = await openBrain({
      events,
      researchTimeoutMs: 60_000,
      search: {
        async search(input, opts) {
          entered();
          await gate;
          return fakeSearch.search(input, opts);
        },
      },
      onResearcher: () => fauxAssistantMessage([fauxToolCall("codemode", { code: 'await tools.web_search({ query: "ESP32-S3-BOX-3" }); text("ok")' })], { stopReason: "toolUse" }),
    });
    try {
      await b.root.submit({ type: "input", content: "Check Amazon MX voice kits" }, ctx);
      await childSearching;
      await new Promise((r) => setTimeout(r, 30));
      release();
      await b.root.abort(ctx);
      const aborted = events.find((e) => e.phase === "settled" && e.outcome === "aborted");
      expect(aborted).toBeDefined();
    } finally {
      release();
      await b.close();
    }
  });
});
