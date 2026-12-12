// A stand-in for the two Gemini API calls dictation makes (src/runtime/dictation.ts): GET /v1beta/models (is the key taken) and
// POST /v1beta/auth_tokens (a one-use token for a recording), kept in memory. It makes tokens, it transcribes nothing. Point a local
// Worker at it with DEV=1, DICTATION_GOOGLE_URL=http://127.0.0.1:8793 and any DICTATION_GOOGLE_API_KEY (.dev.vars.example).
//   node scripts/fake-google-dictation.mjs [port]     GET /calls lists what it was asked, without the keys
import { createServer } from "node:http";

export function fakeGoogleDictation(port = 8793) {
  const calls = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const path = new URL(req.url, "http://google").pathname;
    const json = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/calls") return json(200, calls);
    const key = req.headers["x-goog-api-key"];
    // The key is never kept: only whether one came, and how long it was.
    calls.push({ method: req.method, path, keyLength: typeof key === "string" ? key.length : 0, body });
    if (!key || key === "refused") return json(400, { error: { status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } });
    if (req.method === "GET" && path === "/v1beta/models") return json(200, { models: [] });
    if (req.method === "POST" && path === "/v1beta/auth_tokens") return json(200, { name: `auth_tokens/fake-${++n}`, expireTime: body?.expireTime });
    json(404, { error: { status: "NOT_FOUND" } });
  });
  server.listen(port, "127.0.0.1");
  return { server, calls };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8793);
  fakeGoogleDictation(port);
  console.log(`fake Google (dictation) on http://127.0.0.1:${port}`);
}
