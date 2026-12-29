import { describe, expect, it } from "vite-plus/test";
import { acceptCondensed, needsCondensing, readWords, YAPGATE } from "../src/condense";

const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");
const shot = "![The folded turn](dorks-image:0123456789abcdef0123456789abcdef)";
const pr = "https://github.com/handlemotion/dorks/pull/612";
const code = "```sh\npnpm dev:mock\n```";
const long = `${words(200)}\n\n${shot}\n\nPR: ${pr}\n\n${code}`;

describe("yapgate", () => {
  it("counts the words a reader reads: not code blocks, not link targets", () => {
    expect(readWords(`one two [three](https://example.com/a/b/c)\n${code}`)).toBe(3);
    expect(needsCondensing(words(YAPGATE.words))).toBe(false);
    expect(needsCondensing(words(YAPGATE.words + 1))).toBe(true);
    expect(needsCondensing(`${words(20)}\n\`\`\`\n${words(500)}\n\`\`\``)).toBe(false);
  });

  it("accepts a much shorter rewrite that keeps the image, the PR link and the code block", () => {
    const ok = `Done.\n\n- ${words(30)}\n\n${shot}\n\n${pr}\n\n${code}`;
    expect(acceptCondensed(long, ok)).toBe(ok);
    expect(acceptCondensed(long, "```markdown\n" + ok + "\n```")).toBe(ok); // a wrapping fence is taken off
  });

  it("refuses a rewrite that drops a shared file's download", () => {
    const line = `[Q4.xlsx](dorks-file:${"a".repeat(32)}/1509/Q4.xlsx)`;
    expect(acceptCondensed(`${words(200)}\n\n${line}`, "Done, the sheet is ready.")).toBeNull();
    expect(acceptCondensed(`${words(200)}\n\n${line}`, `Done.\n\n${line}`)).toBe(`Done.\n\n${line}`);
  });

  it("refuses a rewrite that would lose something the user needs, or is not shorter", () => {
    expect(acceptCondensed(long, `Done. ${pr}\n${code}`)).toBeNull(); // the screenshot
    expect(acceptCondensed(long, `Done. ${shot}\n${code}`)).toBeNull(); // the PR
    expect(acceptCondensed(long, `Done. ${shot} ${pr}`)).toBeNull(); // the command
    expect(acceptCondensed(long, `${words(190)} ${shot} ${pr}\n${code}`)).toBeNull(); // barely shorter
    expect(acceptCondensed(long, "")).toBeNull();
    expect(acceptCondensed(long, null)).toBeNull();
    expect(acceptCondensed(long, "x".repeat(YAPGATE.maxChars))).toBeNull(); // the small model's reply was cut off
  });
});
