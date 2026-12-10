import { describe, expect, it } from "vite-plus/test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage, type EntryRecord } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { budgetExtension, COMPACTION, LAST_ROUND } from "../../src/runtime/brainBudget";

type Msg = { role: string; content: unknown };
const textOf = (c: unknown) => (typeof c === "string" ? c : JSON.stringify(c));
const look = defineTool({ name: "look", description: "Look once more", parameters: obj({}), execute: async () => ({ output: [{ type: "text", text: "nothing yet" }] }) });

/** A model that calls `look` every request until it is told to answer. */
async function open(withBudget: boolean, contextWindow = 128_000) {
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "m", contextWindow }] });
  faux.setResponses(
    Array.from({ length: 200 }, () => (context: { messages: readonly Msg[] }) => {
      const last = context.messages.at(-1)!;
      if (last.role === "user" && textOf(last.content) === LAST_ROUND) return fauxAssistantMessage("Looked, found nothing yet.");
      if (last.role === "user" && textOf(last.content).startsWith("chat")) return fauxAssistantMessage("ok");
      if (last.role === "user" && !/keep looking/.test(textOf(last.content))) return fauxAssistantMessage("Summary of the thread so far.");
      return fauxAssistantMessage([fauxToolCall("look", {})], { stopReason: "toolUse" });
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "looking", tools: [look] }));
  if (withBudget) registry.install(budgetExtension());
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: { compaction: COMPACTION } }, ctx);
  const root = await harness.root(ctx, { agent: { model: { provider: "scripted", modelId: "m" }, maxTurns: 3 } });
  const entries = async () => [...(await root.entries({}, 1000, undefined, ctx)).items].sort((a, b) => Number(a.id) - Number(b.id)) as EntryRecord[];
  return { harness, root, entries };
}

describe("the brain's turn budget", () => {
  it("without the last-round note, a run that keeps calling tools ends unanswered at maxTurns", async () => {
    const { harness, root } = await open(false);
    try {
      const settled = await (await root.submit({ type: "input", content: "keep looking" }, ctx)).wait(ctx);
      expect(settled.status).toBe("unanswered");
      expect((settled as { reason?: string }).reason).toBe("turn_limit");
    } finally {
      await harness.close(ctx);
    }
  });

  it("with it, the request before the last round tells the model to answer, and the run ends with an answer", async () => {
    const { harness, root, entries } = await open(true);
    try {
      const settled = await (await root.submit({ type: "input", content: "keep looking" }, ctx)).wait(ctx);
      expect(settled.status).toBe("done");
      const all = await entries();
      expect(all.filter((e) => e.model?.[0]?.role === "toolResult")).toHaveLength(2);
      const answer = all.at(-1)!.model?.[0] as { role: string; content: { type: string; text?: string }[] };
      expect(answer.content.map((b) => b.text).join("")).toBe("Looked, found nothing yet.");
      // The note is for that request only: it never enters the transcript.
      expect(all.some((e) => textOf(e.model?.[0]?.content).includes("last step"))).toBe(false);
    } finally {
      await harness.close(ctx);
    }
  });

  it("compacts a long thread in the background with the brain's settings, keeping the newest entries", async () => {
    const { harness, root, entries } = await open(true, 100_000);
    try {
      for (let i = 0; i < 6; i++) await (await root.submit({ type: "input", content: `chat ${i} ` + "word ".repeat(10_000) }, ctx)).wait(ctx);
      await harness.waitForIdle(ctx);
      const all = await entries();
      expect(all.some((e) => e.kind === "pi.compaction")).toBe(true);
    } finally {
      await harness.close(ctx);
    }
  });
});
