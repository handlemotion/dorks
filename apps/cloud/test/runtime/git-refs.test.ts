import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { parseRefAdvertisement } from "../../src/runtime/git-refs.ts";

const enc = new TextEncoder();
/** One pkt-line: 4 hex digits of the byte length (header included), then the payload. */
const pkt = (payload: string) => {
  const bytes = enc.encode(payload);
  return [...enc.encode((bytes.length + 4).toString(16).padStart(4, "0")), ...bytes];
};
const sha = (c: string) => c.repeat(40);

test("refs after a non-ASCII ref name are kept (lengths are bytes, not characters)", () => {
  const body = new Uint8Array([
    ...pkt("# service=git-upload-pack\n"),
    ...enc.encode("0000"),
    ...pkt(`${sha("a")} HEAD\0multi_ack symref=HEAD:refs/heads/main\n`),
    ...pkt(`${sha("b")} refs/heads/a-é\n`),
    ...pkt(`${sha("c")} refs/heads/main\n`),
    ...pkt(`${sha("d")} refs/tags/v1\n`),
    ...pkt(`${sha("e")} refs/tags/v1^{}\n`),
    ...enc.encode("0000"),
  ]);
  const refs = parseRefAdvertisement(body);
  assert.equal(refs.get("HEAD"), sha("a"));
  assert.equal(refs.get("refs/heads/a-é"), sha("b"));
  assert.equal(refs.get("refs/heads/main"), sha("c"));
  assert.equal(refs.get("refs/tags/v1"), sha("e"), "a peeled tag records the commit");
});

test("a truncated or malformed advertisement stops without throwing", () => {
  assert.deepEqual([...parseRefAdvertisement(enc.encode("00ff" + sha("a") + " HEAD"))], []);
  assert.deepEqual([...parseRefAdvertisement(enc.encode("zzzz"))], []);
});
