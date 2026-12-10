import { describe, expect, it } from "vite-plus/test";
import { cardChoice, cardRequest, parseCard } from "./cards.ts";

const offer = {
  title: "Nightly build",
  text: "The nightly job is green again. Want me to drop the Node 22 pin from the release workflow too?",
  actions: [
    { label: "Do it", reply: "Yes, drop the pin there too" },
    { label: "Not now", reply: "Not now" },
    { label: "See the run", url: "https://github.com/acme/demo/actions/runs/1" },
  ],
};

describe("dork cards", () => {
  it("parses a card with reply and link actions, trimming the words", () => {
    const card = parseCard({ ...offer, title: "  Nightly build " });
    expect(card?.title).toBe("Nightly build");
    expect(card?.actions).toHaveLength(3);
  });

  it("refuses a card without actions, with more than three, or with repeated labels or replies", () => {
    expect(parseCard({ ...offer, actions: [] })).toBeUndefined();
    expect(parseCard({ ...offer, actions: [...offer.actions, { label: "Later", reply: "Later" }] })).toBeUndefined();
    expect(parseCard({ ...offer, actions: [offer.actions[0], { ...offer.actions[1], label: "Do it" }] })).toBeUndefined();
    expect(parseCard({ ...offer, actions: [offer.actions[0], { label: "Sure", reply: "Yes, drop the pin there too" }] })).toBeUndefined();
  });

  it("refuses unknown fields, an action that is neither a reply nor a link, and non-http links", () => {
    expect(parseCard({ ...offer, kind: "offer" })).toBeUndefined();
    expect(parseCard({ ...offer, actions: [{ label: "Do it" }] })).toBeUndefined();
    expect(parseCard({ ...offer, actions: [{ label: "Run", url: "javascript:alert(1)" }] })).toBeUndefined();
    expect(parseCard(undefined)).toBeUndefined();
  });

  it("reads the action taken from the next message, only a reply action's exact words", () => {
    const card = parseCard(offer)!;
    expect(cardChoice(card, "Not now")).toBe(1);
    expect(cardChoice(card, " Yes, drop the pin there too\n")).toBe(0);
    expect(cardChoice(card, "not now")).toBeUndefined();
    expect(cardChoice(card, "See the run")).toBeUndefined();
    expect(cardChoice(card, undefined)).toBeUndefined();
  });

  it("has a JSON schema an MCP tool can list", () => {
    const schema = cardRequest.toJSONSchema({ io: "input" });
    expect(schema.required).toEqual(["title", "text", "actions"]);
    expect(Object.keys(schema.properties!)).toEqual(["title", "text", "actions"]);
  });
});
