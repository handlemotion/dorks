import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { listening, Services, withPort } from "../src/services";
import { tmp } from "./helpers";

// Services (docs/services.md) with real processes: a start waits until the port listens and shows a UI as a preview, a second start
// finds it running, a service that dies is reported with its output, and a stop takes the whole process group down.

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

function services() {
  const work = tmp("work-");
  const shown: number[] = [];
  const hidden: number[] = [];
  const seen: string[] = [];
  const svc = new Services({
    workDir: work,
    logDir: join(tmp("logs-"), "services"),
    runAs: null,
    env: () => process.env,
    showPreview: async (port) => (shown.push(port), `https://preview.test/${port}`),
    hidePreview: (port) => void hidden.push(port),
    onExercise: (e) => void seen.push(`${e.service}${e.method ? ` ${e.method} ${e.path}` : ""}`),
    log: () => {},
  });
  return { svc, shown, hidden, seen };
}

describe("services", () => {
  it("move a service's own port to the internal one where its command names it, and nothing that only looks like it", () => {
    expect(withPort("vite --host 0.0.0.0 --port 3000 --strictPort", 3000, 41000)).toBe("vite --host 0.0.0.0 --port 41000 --strictPort");
    expect(withPort("APP_PORT=4750 API=http://localhost:8787 node s.js", 4750, 41000)).toBe("APP_PORT=41000 API=http://localhost:8787 node s.js");
    expect(withPort("serve --port=3000 13000 3000.1 v3000 localhost:3000/x", 3000, 41000)).toBe("serve --port=41000 13000 3000.1 v3000 localhost:41000/x");
  });

  it("start a build's service behind its recorder, wait for its port, show it, find it running again, and stop its whole process group", async () => {
    const port = await freePort();
    const { svc, shown, hidden, seen } = services();
    // A wrapper shell whose child listens late, like pnpm -> vite, on the PORT it is given: the stop has to reach the child too.
    const server = `node -e "setTimeout(() => require('http').createServer((q, s) => s.end('hello ' + q.url)).listen(process.env.PORT), 400)"`;
    svc.set([{ name: "web", command: `echo starting; ${server}`, port, preview: true }]);

    const r = await svc.start({ name: "web", waitSeconds: 20 });
    expect(r).toMatchObject({ name: "web", state: "running", already: false, url: `https://preview.test/${port}` });
    expect(r.readyMs).toBeGreaterThan(300);
    expect(r.tail).toContain("starting");
    expect(r.recordedPort).toBeUndefined();
    // Through the service's own port, over IPv4 and IPv6, two requests on one connection: each is noted, method and path.
    expect(await (await fetch(`http://127.0.0.1:${port}/cart?id=7`)).text()).toBe("hello /cart?id=7");
    expect(await (await fetch(`http://[::1]:${port}/a`, { method: "POST", body: "GET /fake HTTP/1.1" })).text()).toBe("hello /a");
    expect(await (await fetch(`http://[::1]:${port}/b`)).text()).toBe("hello /b");
    expect(seen).toEqual(["web GET /cart?id=7", "web POST /a", "web GET /b"]);
    expect(shown).toEqual([port]);

    expect(await svc.start({ name: "web" })).toMatchObject({ state: "running", already: true });
    expect(shown).toEqual([port]);

    expect(await svc.stop("web")).toMatchObject({ state: "stopped" });
    expect(await listening(port)).toBe(false);

    // It ignores PORT and takes its own port: the recorder goes on another one, which is what it reports and shows. The shell exits on
    // SIGTERM, its child ignores it and keeps the port: the stop still takes the group down.
    const stubborn = `node -e "process.on('SIGTERM', () => {}); require('http').createServer((q, s) => s.end('x')).listen(${port - 1} + 1)" & wait`; // not named as such, so not rewritten
    const own = await svc.start({ name: "stubborn", command: stubborn, port, preview: true, waitSeconds: 20 });
    expect(own.recordedPort).toBeGreaterThan(0);
    // Its preview opened on the port it names while it booted, and moved to the one that records.
    expect(shown).toEqual([port, port, own.recordedPort]);
    expect(own.url).toBe(`https://preview.test/${own.recordedPort}`);
    expect(hidden).toEqual([port, port]); // the first one's stop, and the move
    seen.length = 0;
    await (await fetch(`http://127.0.0.1:${port}/direct`)).text();
    await (await fetch(`http://127.0.0.1:${own.recordedPort}/recorded`)).text();
    expect(seen).toEqual(["stubborn GET /recorded"]);
    await svc.stop("stubborn");
    expect(await listening(port)).toBe(false);
    expect(await listening(own.recordedPort!)).toBe(false);

    // A program without a port runs when it starts: that is its exercise.
    await svc.start({ name: "cli", command: "echo ran" });
    expect(seen).toContain("cli");
  }, 30_000);

  it("keep one preview across restarts of a service that ignores PORT, notice when it dies behind its recorder, and take it down on a stop", async () => {
    const port = await freePort();
    const { svc, shown, hidden } = services();
    const command = `node -e "require('http').createServer((q, s) => s.end('x')).listen(${port - 1} + 1)"`;
    const first = await svc.start({ name: "dev", command, port, preview: true, waitSeconds: 20 });
    const side = first.recordedPort!;
    expect(side).toBeGreaterThan(0);
    const again = await svc.start({ name: "dev", restart: true, waitSeconds: 20 });
    expect(again).toMatchObject({ state: "running", recordedPort: side });
    // The first start tried its own port while it booted; the restart knows better.
    expect(shown.filter((p) => p !== side)).toEqual([port]);
    expect(hidden).toEqual([port]);

    expect(await svc.alive(side)).toBe(true);
    process.kill(-again.pid!, "SIGKILL");
    await expect.poll(() => svc.alive(side), { timeout: 5_000 }).toBe(false);
    expect(await listening(side)).toBe(true); // the recorder still answers, which is why alive() looks behind it

    await svc.stop("dev");
    expect(hidden).toEqual([port, side]);
  }, 60_000);

  it("report a service that exits before it listens, with its output; refuse a build service's name with another command", async () => {
    const port = await freePort();
    const { svc } = services();
    svc.set([{ name: "api", command: "sleep 30", port }]);
    const r = await svc.start({ name: "broken", command: "echo cannot find module vite; exit 3", port, waitSeconds: 10 });
    expect(r).toMatchObject({ state: "exited", exitCode: 3 });
    expect(r.tail).toContain("cannot find module vite");
    expect(svc.list().map((s) => [s.name, s.source])).toEqual([
      ["api", "build"],
      ["broken", "adhoc"],
    ]);
    await expect(svc.start({ name: "api", command: "true" })).rejects.toThrow(/one of the build's services/);
    await expect(svc.start({ name: "nope" })).rejects.toThrow(/This box has: api, broken/);

    // A port another process holds: readiness would pass on the wrong program, so it is refused.
    const other = createServer().listen(port, "127.0.0.1");
    await new Promise((r) => other.once("listening", r));
    await expect(svc.start({ name: "api" })).rejects.toThrow(/already in use by another process/);
    other.close();
  }, 30_000);
});
