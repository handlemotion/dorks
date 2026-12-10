import { describe, expect, it } from "vite-plus/test";
import { setupNeedOf, setupNeededText } from "./setupNeed.ts";

describe("setup need", () => {
  it("reads back the need a refusal was tagged with", () => {
    expect(setupNeedOf(setupNeededText("github", "Authorize your GitHub account first."))).toBe("github");
    expect(setupNeedOf(setupNeededText("boat", "Connect Boat first."))).toBe("boat");
  });
  it("finds no need in an untagged error or none at all", () => {
    expect(setupNeedOf("Error: timed out")).toBeUndefined();
    expect(setupNeedOf("[setup:linear] no such need")).toBeUndefined();
    expect(setupNeedOf(undefined)).toBeUndefined();
  });
});
