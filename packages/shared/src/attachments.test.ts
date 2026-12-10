import { describe, expect, it } from "vite-plus/test";
import { attachedImages } from "./attachments.ts";

const ID1 = "a".repeat(32);
const ID2 = "b".repeat(32);

describe("attachedImages", () => {
  it("is null for a message with no attachment, or nothing to load with", async () => {
    expect(await attachedImages("hello", async () => null)).toBeNull();
    expect(await attachedImages(`see ![x](dorks-image:${ID1})`)).toBeNull();
  });

  it("numbers the images that load and notes the ones that do not", async () => {
    const load = async (id: string) => (id === ID1 ? { mime: "image/png", data: "AAAA" } : null);
    const a = await attachedImages(`look ![shot](dorks-image:${ID1}) and ![](dorks-image:${ID2})`, load);
    expect(a?.text).toBe("look [Image 1: shot] and [image: attached, but it could not be loaded]");
    expect(a?.images).toEqual([{ mime: "image/png", data: "AAAA", label: "shot" }]);
  });

  it("gives an image-only message a text part", async () => {
    const a = await attachedImages(`![a](dorks-image:${ID1})`, async () => ({ mime: "image/jpeg", data: "BBBB" }));
    expect(a?.text).toBe("[Image 1: a]");
  });
});
