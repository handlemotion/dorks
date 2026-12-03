// CPU cost of a long transcript in the client (EventsFeed and the shared fold), with no browser: folding the whole history, opening a
// chat and paging to its top, and live events into a loaded chat. TURNS=600 is about 20k events.
//   node --expose-gc packages/client/scripts/feed-bench.ts
import { EventsFeed } from "../src/events.ts";
import { foldHistory } from "@dorks/shared";

const TURNS = Number(process.env.TURNS ?? 150);
function gen(turns: number) {
  const ev: any[] = [];
  let seq = 0;
  const ts = () => 1_700_000_000_000 + seq * 1000;
  for (let t = 0; t < turns; t++) {
    ev.push({ seq: ++seq, ts: ts(), type: "user_message", text: "Please do the thing number " + t });
    for (let k = 0; k < 6; k++) {
      const id = "tool_" + t + "_" + k;
      ev.push({ seq: ++seq, ts: ts(), type: "tool_use", toolId: id, name: "Bash", summary: "ls -la src/" + k, input: { command: "ls -la src/" + k, description: "List files" } });
      ev.push({ seq: ++seq, ts: ts(), type: "tool_result", toolId: id, ok: true, preview: "file".repeat(40) });
    }
    const mid = "msg_" + t;
    for (let d = 0; d < 18; d++) ev.push({ seq: ++seq, ts: ts(), type: "assistant_delta", messageId: mid, text: "word ".repeat(8) });
    ev.push({ seq: ++seq, ts: ts(), type: "assistant_message", messageId: mid, text: "word ".repeat(8 * 18) });
    ev.push({ seq: ++seq, ts: ts(), type: "turn_complete", outcome: "done", finalMessageId: mid, durationMs: 12000 });
  }
  return ev;
}
const all = gen(TURNS);
const api = {
  async events(_id: string, q: any) {
    let rows = all;
    if (q.after !== undefined) {
      rows = rows.filter((e) => e.seq > q.after);
      const page = rows.slice(0, q.limit);
      return { events: page.map((e) => ({ ...e })), hasMore: rows.length > page.length };
    }
    if (q.before !== undefined) rows = rows.filter((e) => e.seq < q.before);
    const page = rows.slice(Math.max(0, rows.length - q.limit));
    return { events: page.map((e) => ({ ...e })), hasMore: rows.length > page.length };
  },
} as any;

const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1];
const out: Record<string, string> = { events: String(all.length) };

// 1. fold the whole history
{
  const xs = [];
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    foldHistory(all);
    xs.push(performance.now() - t);
  }
  out.foldHistoryMs = median(xs).toFixed(2);
}

// 2. open the chat, then page up to the top (160 first, 400 per older page)
async function openAndScroll() {
  const feed = new EventsFeed(
    api,
    "d",
    160,
    () => {},
    () => 1000,
    400,
  );
  const unsub = feed.subscribe(() => {});
  await feed.loadInitial();
  const t0 = performance.now();
  let pages = 0;
  while (feed.getSnapshot().canLoadMore) {
    feed.loadMore();
    pages++;
    while (feed.getSnapshot().loadingMore) await new Promise((r) => setImmediate(r));
  }
  return { feed, unsub, ms: performance.now() - t0, pages };
}
{
  const xs = [];
  let pages = 0;
  for (let i = 0; i < 5; i++) {
    const r = await openAndScroll();
    xs.push(r.ms);
    pages = r.pages;
    r.unsub();
  }
  out.scrollToTopMs = median(xs).toFixed(1);
  out.pages = String(pages);
}

// 3. live streaming into a fully loaded chat: deltas one at a time, then bursts of 20
const { feed } = await openAndScroll();
let seq = all.at(-1).seq;
const stream = async (n: number, burst: number) => {
  const t = performance.now();
  for (let i = 0; i < n; i += burst) {
    const evs = [];
    for (let j = 0; j < burst; j++) evs.push({ seq: ++seq, ts: Date.now(), type: "assistant_delta", messageId: "live_" + (seq >> 6), text: "word " });
    feed.ingest(evs);
    await new Promise((r) => setImmediate(r));
  }
  return ((performance.now() - t) / n) * 1000;
};
await stream(200, 1);
out.liveDeltaUsPerEvent = (await stream(2000, 1)).toFixed(1);
out.liveBurst20UsPerEvent = (await stream(2000, 20)).toFixed(1);
// tool results arriving for calls made in this turn
{
  const t = performance.now();
  const n = 1000;
  for (let i = 0; i < n; i++) {
    const id = "lt" + i;
    feed.ingest([{ seq: ++seq, ts: 0, type: "tool_use", toolId: id, name: "Bash", summary: "x" } as any, { seq: ++seq, ts: 0, type: "tool_result", toolId: id, ok: true, preview: "y" } as any]);
    await new Promise((r) => setImmediate(r));
  }
  out.liveToolPairUs = (((performance.now() - t) / n) * 1000).toFixed(1);
}
(globalThis as any).gc?.();
out.heapMB = (process.memoryUsage().heapUsed / 1e6).toFixed(1);
console.log(JSON.stringify(out));
