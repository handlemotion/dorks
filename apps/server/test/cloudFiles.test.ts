import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { cloudAccount } from "../src/services/cloudAccount";
import { saveCloudFile } from "../src/services/cloudFiles";

const id = "a".repeat(32);
const app = {} as never;
afterEach(() => void vi.restoreAllMocks());

it("saves a shared file under its name, and never over one that is there", async () => {
  const request = vi.spyOn(cloudAccount, "request").mockImplementation(async () => new Response(new Uint8Array([0x50, 0x4b, 0, 255])));
  const dir = join(mkdtempSync(join(tmpdir(), "files-")), "Downloads");
  expect(await saveCloudFile(app, "org1", id, "../../Q4.xlsx", dir)).toEqual({ path: join(dir, "Q4.xlsx") });
  await saveCloudFile(app, "org1", id, "Q4.xlsx", dir);
  expect(readdirSync(dir).sort()).toEqual(["Q4 (1).xlsx", "Q4.xlsx"]);
  expect([...readFileSync(join(dir, "Q4.xlsx"))]).toEqual([0x50, 0x4b, 0, 255]);
  expect(request.mock.calls[0]![1]).toBe(`/v1/orgs/org1/api/files/${id}`);
});

it("says when the file is gone, and writes nothing", async () => {
  vi.spyOn(cloudAccount, "request").mockImplementation(async () => new Response("{}", { status: 404 }));
  const dir = mkdtempSync(join(tmpdir(), "files-"));
  await expect(saveCloudFile(app, "org1", id, "a.md", dir)).rejects.toThrow("no longer available");
  await expect(saveCloudFile(app, "org1", "../x", "a.md", dir)).rejects.toThrow("Not a shared file");
  expect(readdirSync(dir)).toEqual([]);
});
