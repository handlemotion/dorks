import { AgentProcess, type AgentContext } from "./agent";
import { obj, parseLine, str, type Json } from "./json";

export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data: Json,
  ) {
    super(message);
  }
}

/** ACP v1 is bidirectional JSON-RPC over newline-delimited stdio. */
export class AcpConnection {
  readonly process: AgentProcess;
  private nextId = 0;
  private pending = new Map<number, (message: Json) => void>();

  constructor(
    ctx: AgentContext,
    bin: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    private update: (params: Json) => void,
    onClose: (code: number | null) => void,
  ) {
    this.process = new AgentProcess({
      name: "Devin ACP",
      bin,
      args,
      cwd: ctx.cwd,
      env,
      runAs: ctx.runAs,
      log: ctx.log,
      onLine: (line) => this.receive(parseLine(line) ?? {}),
      onClose: (code) => {
        for (const resolve of this.pending.values()) resolve({ error: { code: -32000, message: "Devin ACP disconnected" } });
        onClose(code);
      },
    });
  }

  initialize() {
    return this.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "dorks", version: "1" } });
  }

  async send(method: string, params: Json) {
    await this.process.write({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: Json, timeoutMs = 30_000): Promise<Json> {
    return this.begin(method, params, timeoutMs).response;
  }

  begin(method: string, params: Json, timeoutMs = 0) {
    const id = ++this.nextId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = new Promise<Json>((resolve, reject) => {
      this.pending.set(id, resolve);
      if (timeoutMs > 0) timer = setTimeout(() => reject(new Error("Devin ACP request timed out")), timeoutMs);
    });
    const written = this.process.write({ jsonrpc: "2.0", id, method, params });
    const response = Promise.all([reply, written])
      .then(([message]) => {
        const error = obj(message.error);
        if (message.error) throw new AcpError(Number(error.code), str(error.message), obj(error.data));
        return obj(message.result);
      })
      .finally(() => {
        clearTimeout(timer);
        this.pending.delete(id);
      });
    return { written, response };
  }

  private receive(message: Json) {
    const { id, method } = message;
    if (method === "session/update") return this.update(obj(message.params));
    if (typeof method === "string" && id != null) {
      // The agent runs its own tools. Respect anything that still asks for permission, including Devin org policies.
      const reply = method === "session/request_permission" ? { result: { outcome: { outcome: "cancelled" } } } : { error: { code: -32601, message: "Unsupported client method" } };
      void this.process.write({ jsonrpc: "2.0", id, ...reply }).catch(() => {});
    } else if (typeof id === "number") {
      this.pending.get(id)?.(message);
    }
  }
}
