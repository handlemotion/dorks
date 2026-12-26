// A stand-in for the ElevenLabs calls dictation makes (src/runtime/dictation.ts), kept in memory:
// POST /v1/single-use-token/realtime_scribe (a one-use token) and the WebSocket /v1/speech-to-text/realtime, which takes the
// microphone's audio and answers with a scripted sentence, a word for every 0.3 seconds heard. Point a local Worker at it with
// DEV=1, DICTATION_ELEVENLABS_URL=http://127.0.0.1:8794 and any DICTATION_ELEVENLABS_API_KEY (.dev.vars.example).
//   node scripts/fake-elevenlabs-dictation.mjs [port]     GET /calls lists what it was asked, without the keys
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const WORDS = "Run the tests, luego abre un pull request, and tell me what changed.".split(" ");
const BYTES_A_WORD = 16_000 * 2 * 0.3;

export function fakeElevenLabsDictation(port = 8794) {
  const calls = [];
  const tokens = new Set();
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://elevenlabs");
    const json = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (pathname === "/calls") return json(200, calls);
    const key = req.headers["xi-api-key"];
    // The key is never kept: only whether one came, and how long it was.
    calls.push({ method: req.method, path: pathname, query: Object.fromEntries(searchParams), keyLength: typeof key === "string" ? key.length : 0 });
    if (!key || key === "refused") return json(401, { detail: { status: "invalid_api_key" } });
    if (req.method !== "POST" || pathname !== "/v1/single-use-token/realtime_scribe") return json(404, { detail: "Not Found" });
    const token = "sutkn_" + randomUUID();
    tokens.add(token);
    json(200, { token });
  });
  new WebSocketServer({ server, path: "/v1/speech-to-text/realtime" }).on("connection", (ws, req) => {
    const { token, ...query } = Object.fromEntries(new URL(req.url, "http://elevenlabs").searchParams);
    const call = { method: "WS", query, token: tokens.delete(token) ? "accepted" : "refused", bytes: 0, commits: 0 };
    calls.push(call);
    const say = (message_type, more) => ws.send(JSON.stringify({ message_type, ...more }));
    if (call.token === "refused") {
      say("auth_error", { error: "The token was used or is not known." });
      return ws.close(1008);
    }
    say("session_started", { session_id: randomUUID(), config: query });
    let committed = 0;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      call.bytes += Buffer.from(m.audio_base_64, "base64").length;
      const heard = Math.floor(call.bytes / BYTES_A_WORD);
      const text = Array.from({ length: heard - committed }, (_, i) => WORDS[(committed + i) % WORDS.length]).join(" ");
      if (m.commit) call.commits++;
      if (m.commit && !text) return say("commit_throttled", { error: "Too little audio to commit." });
      if (!text) return;
      // A sentence that ends is a pause, which is final by itself.
      if (!m.commit && heard % WORDS.length) return say("partial_transcript", { text });
      committed = heard;
      say("committed_transcript", { text });
    });
  });
  server.listen(port, "127.0.0.1");
  return { server, calls };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? 8794);
  fakeElevenLabsDictation(port);
  console.log(`fake ElevenLabs (dictation) on http://127.0.0.1:${port}`);
}
