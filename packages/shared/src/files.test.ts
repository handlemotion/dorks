import { expect, it } from "vite-plus/test";
import { fileMarkdown, fileSizeLabel, parseFileLink, safeFileName } from "./cards.ts";

const id = "0123456789abcdef0123456789abcdef";

it("a file's line carries its id, size and name, whatever the name holds", () => {
  for (const name of ["Q4 revenue.xlsx", "notes (final) [v2].md", "100% done!.csv", "予算 2027.xlsx", "it's*.txt".replace("*", "")]) {
    const line = fileMarkdown({ id, name, size: 48213 });
    const target = /\]\(([^()\s]+)\)$/.exec(line)?.[1];
    expect(parseFileLink(target!)).toEqual({ id, name, size: 48213 });
  }
});

it("anything that is not a shared file's target is no file", () => {
  for (const href of ["dorks-file:abc/1/a.md", `dorks-file:${id}`, `dorks-file:${id}/1/%zz`, `https://x.example/${id}/1/a.md`]) expect(parseFileLink(href)).toBeUndefined();
});

it("a name can never leave the folder it is saved in", () => {
  expect(safeFileName("../../etc/passwd")).toBe("passwd");
  expect(safeFileName("C:\\Users\\ada\\plan.md")).toBe("plan.md");
  expect(safeFileName("..")).toBe("file");
  expect(safeFileName(".zshrc")).toBe("zshrc");
  expect(safeFileName("a\u202Excod.exe")).toBe("a xcod.exe");
  const long = safeFileName("x".repeat(300) + ".xlsx");
  expect(long).toHaveLength(120);
  expect(long.endsWith(".xlsx")).toBe(true);
});

it("sizes read in a few characters", () => {
  expect([812, 48213, 3_355_443, 25 * 1024 * 1024].map(fileSizeLabel)).toEqual(["812 B", "47 KB", "3.2 MB", "25 MB"]);
});
