import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { errTag, type Log } from "./redact";

// The recording proxy in front of every service with a port (services.ts; docs/services.md, "Live verification"). The service listens on
// an internal port the bridge picked; the proxy owns the service's own port and passes bytes both ways untouched, so any protocol works
// (HTTP, WebSockets, a database's wire protocol, a server that speaks first). It only reads the client's side of a connection that opens
// with an HTTP/1 request line, and notes each request line it sees: method and path, never headers or bodies. Those notes are what tells
// the live-test gate (verify.ts) that the running software was exercised.

/** A request line at the start of a line: `GET /cart HTTP/1.1`. */
const REQUEST_LINE = /(?:^|\r?\n)([A-Z]{3,10}) (\S{1,2048}) HTTP\/1\.[01]\r?\n/g;
const FIRST = /^[A-Z]{3,10} \S/;
/** How much of a line split across reads is held to be read with the next one. */
const CARRY = 4096;

export interface SeenRequest {
  method: string;
  path: string;
}

/** Reads one connection's client bytes and calls `onRequest` for each request line; gives up for good once they are not HTTP/1. */
export function requestScanner(onRequest: (r: SeenRequest) => void): (chunk: Buffer) => void {
  let state: "first" | "http" | "other" = "first";
  let carry = "";
  return (chunk) => {
    if (state === "other") return;
    const text = carry + chunk.toString("latin1");
    if (state === "first") {
      if (text.length < 4) return void (carry = text);
      // TLS, HTTP/2 with prior knowledge, a database's startup packet: not ours to read.
      if (!FIRST.test(text) || text.startsWith("PRI * HTTP/2")) return void ((state = "other"), (carry = ""));
      state = "http";
    }
    let last = 0;
    for (const m of text.matchAll(REQUEST_LINE)) {
      onRequest({ method: m[1]!, path: m[2]! });
      last = m.index! + m[0].length;
    }
    carry = text.slice(Math.max(last, text.length - CARRY));
  };
}

export interface Recorder {
  port: number;
  close(): void;
}

/**
 * Listens on `port` (0: any free port), on every address (IPv6 and IPv4 where the box has both), and passes each connection to the
 * service on localhost:`target`. Rejects when the port cannot be bound.
 */
export async function startRecorder(o: { port: number; target: number; onRequest: (r: SeenRequest) => void; log?: Log }): Promise<Recorder> {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const up = connect({ host: "localhost", port: o.target, autoSelectFamily: true });
    sockets.add(client);
    const scan = requestScanner(o.onRequest);
    const kill = () => {
      client.destroy();
      up.destroy();
    };
    client.on("data", (c: Buffer) => {
      try {
        scan(c);
      } catch {
        // a note missed is never worth a broken connection
      }
    });
    client.pipe(up);
    up.pipe(client);
    client.on("error", kill);
    up.on("error", kill);
    client.on("close", () => {
      sockets.delete(client);
      up.destroy();
    });
    up.on("close", () => client.destroy());
  });
  server.on("error", (e) => o.log?.("recording proxy error:", errTag(e)));
  await listen(server, o.port);
  return {
    port: (server.address() as AddressInfo).port,
    close() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

/** `::` takes IPv4 too on a dual-stack box; a box without IPv6 gets `0.0.0.0`. */
async function listen(server: Server, port: number) {
  for (const host of ["::", "0.0.0.0"]) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen({ port, host, ipv6Only: false }, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (host === "0.0.0.0" || (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL")) throw e;
    }
  }
}

/** A port nothing listens on right now (the kernel's pick, released at once). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}
