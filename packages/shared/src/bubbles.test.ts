import { describe, expect, it } from "vite-plus/test";
import { toBubbles } from "./bubbles.ts";

describe("toBubbles", () => {
  it("splits on a line of --- and on short paragraphs, never code or lists", () => {
    expect(toBubbles("One.\n---\nTwo.")).toEqual(["One.", "Two."]);
    expect(toBubbles("One.\n\nTwo.")).toEqual(["One.", "Two."]);
    expect(toBubbles("Steps:\n\n- a\n- b")).toEqual(["Steps:\n\n- a\n- b"]);
  });
  it("sends nothing for silence or for a tool call's empty text", () => {
    expect(toBubbles("(pass)")).toEqual([]);
    expect(toBubbles(" NOTHING NEW ")).toEqual([]);
    expect(toBubbles("")).toEqual([]);
  });
});
