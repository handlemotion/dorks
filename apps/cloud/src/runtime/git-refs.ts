// git's smart-HTTP ref advertisement (GET <repo>.git/info/refs?service=git-upload-pack), parsed from its bytes: pkt-lines are 4 hex
// digits of length (header included, in bytes) then the payload; "0000" is a flush. Payloads are "<sha> <ref>" (the first followed by
// "\0<capabilities>"), after a "# service=..." banner. Lengths count bytes, so a ref name with non-ASCII characters must not shift
// the offsets: each payload is cut from the bytes and decoded on its own.
const ascii = new TextDecoder("latin1");
const utf8 = new TextDecoder();

/** Ref name -> commit sha. A peeled tag (`refs/tags/v1^{}`) records the commit under the tag's name, over the tag object. */
export function parseRefAdvertisement(body: Uint8Array): Map<string, string> {
  const refs = new Map<string, string>();
  for (let i = 0; i + 4 <= body.length;) {
    const len = parseInt(ascii.decode(body.subarray(i, i + 4)), 16);
    if (Number.isNaN(len)) break;
    if (len === 0) {
      i += 4;
      continue;
    }
    if (len < 4 || i + len > body.length) break;
    const m = /^([0-9a-f]{40}) ([^\0\n]+)/.exec(utf8.decode(body.subarray(i + 4, i + len)));
    i += len;
    if (!m) continue;
    const [, sha, name] = m;
    if (name.endsWith("^{}")) refs.set(name.slice(0, -3), sha);
    else if (!refs.has(name)) refs.set(name, sha);
  }
  return refs;
}
