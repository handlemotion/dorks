import { describe, expect, it } from "vite-plus/test";
import { DictationDraft, pcmLevels } from "./dictationDraft.ts";

describe("DictationDraft", () => {
  it("adds speech after the text that is there, replacing only its own guess", () => {
    const d = new DictationDraft("Fix the login page.");
    expect(d.interim("and at")).toBe("Fix the login page. and at");
    expect(d.interim("and add")).toBe("Fix the login page. and add");
    expect(d.final("And add a test.")).toBe("Fix the login page. And add a test.");
    expect(d.interim("then")).toBe("Fix the login page. And add a test. then");
    expect(d.final("")).toBe("Fix the login page. And add a test.");
  });

  it("starts an empty draft without a space, and keeps a line break", () => {
    expect(new DictationDraft("").interim("hello")).toBe("hello");
    expect(new DictationDraft("One\n").interim("two")).toBe("One\ntwo");
  });

  it("keeps what is typed while recording, before and after the guess", () => {
    const d = new DictationDraft("Fix");
    d.interim("the log");
    expect(d.typed("Please fix the log now")).toBe(true);
    expect(d.interim("the login")).toBe("Please fix the login now");
    expect(d.final("the login page")).toBe("Please fix the login page now");
    expect(d.interim("today")).toBe("Please fix the login page now today");
  });

  it("does not take its own writing, back late from the field, for typing", () => {
    const d = new DictationDraft("Fix");
    d.interim("the", 0);
    d.interim("the login", 10);
    expect(d.typed("Fix the", 20)).toBe(false);
    expect(d.typed("Fix the login", 30)).toBe(false);
    expect(d.text).toBe("Fix the login");
    // Deleting back to an earlier text is typing.
    expect(d.typed("Fix the", 40)).toBe(true);
  });
});

it("pcmLevels: a bar for each 50 ms, silent at 0 and loud near 1", () => {
  const pcm = new Int16Array(1600);
  for (let i = 800; i < 1600; i++) pcm[i] = i % 2 ? 12000 : -12000;
  const [quiet, loud] = pcmLevels(new Uint8Array(pcm.buffer));
  expect(quiet).toBe(0);
  expect(loud).toBeGreaterThan(0.9);
  expect(pcmLevels(new Uint8Array(0))).toEqual([]);
});
