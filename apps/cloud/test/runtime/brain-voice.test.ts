import { describe, expect, it } from "vite-plus/test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage, type EntryRecord } from "@earendil-works/pi-durable";
import { SENT_BACK, sentBack, voiceExtension } from "../../src/runtime/brainVoice";

const TELLS = "Great question! It's not just fast, but seamless \u2014 a real game-changer. That's the win.";
const GOOD = "Pi dorks run on Pi now. Want the details?";

/** One run through Pi's real Harness with the voice check installed; the faux model answers with `answers` in order. */
async function run(answers: string[], input = "pitch me") {
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "m" }] });
  const asked: string[] = [];
  faux.setResponses(
    answers.map((a) => (context: { messages: readonly { role: string; content: unknown }[] }) => {
      const last = context.messages.at(-1)!;
      asked.push(typeof last.content === "string" ? last.content : JSON.stringify(last.content));
      return fauxAssistantMessage(a);
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const reasons: string[] = [];
  registry.install(voiceExtension({ onSentBack: (r) => reasons.push(r) }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "scripted", modelId: "m" } } });
    const settled = await (await root.submit({ type: "input", content: input }, ctx)).wait(ctx);
    const entries = [...(await root.entries({}, 100, undefined, ctx)).items].sort((a, b) => Number(a.id) - Number(b.id)) as EntryRecord[];
    const back = sentBack(entries);
    const shown = entries.flatMap((e) => {
      const m = e.model?.[0];
      if (m?.role !== "assistant" || back.has(String(e.id))) return [];
      return [m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("")];
    });
    return { settled, shown, reasons, asked };
  } finally {
    await harness.close(ctx);
  }
}

describe("the brain's voice check (onYield)", () => {
  it("lets a reply in the budget and voice stand", async () => {
    const r = await run([GOOD]);
    expect(r.settled.status).toBe("done");
    expect(r.shown).toEqual([GOOD]);
    expect(r.reasons).toEqual([]);
  });

  it("sends a reply with AI tells back once, with the box Stop hook's reason, and shows only the rewrite", async () => {
    const r = await run([TELLS, GOOD]);
    expect(r.settled.status).toBe("done");
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(/reads as AI-written/);
    expect(r.asked[1]).toMatch(new RegExp("^" + SENT_BACK.replace(/[().]/g, "\\$&")));
    expect(r.shown).toEqual([GOOD]);
  });

  it("sends a reply over the budget back, and lets the rewrite stand whatever it says", async () => {
    const long = "word ".repeat(120).trim() + ".";
    const r = await run([long, long]);
    expect(r.settled.status).toBe("done");
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(/too long for the user/);
    expect(r.shown).toEqual([long]);
  });

  it("sends a bare ack in words back once, pointing at a reaction, and shows the (pass) that replaces it", async () => {
    const r = await run(["On it.", "(pass)"]);
    expect(r.settled.status).toBe("done");
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(/only acknowledges[\s\S]*message_react/);
    expect(r.shown).toEqual(["(pass)"]);
  });

  it("never sends (pass) back", async () => {
    const r = await run(["(pass)"]);
    expect(r.reasons).toEqual([]);
    expect(r.shown).toEqual(["(pass)"]);
  });
});
