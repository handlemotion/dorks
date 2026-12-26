import { describe, expect, it } from "vite-plus/test";
import { BoxNotFoundError } from "../src/box";
import {
  describeNamespaceFailure,
  instanceOf,
  MAC_BOOTSTRAP,
  MAC_SHAPE,
  namespaceClient,
  namespaceMacBox,
  NamespaceError,
  NAMESPACE_TOKEN_GRANT,
  nsBoxId,
  nscTokenCreateArgs,
  nscTokenCreateCommand,
  parseNamespaceToken,
} from "../src/namespace";
import { runcloudClient, RunCloudError } from "../src/runcloud";

// Contract tests against a fake of Namespace's Connect JSON API, shaped after the public proto
// (namespace.cloud.compute.v1beta, the TypeScript SDK's compute_pb.ts and command_pb.ts).

type Call = { url: string; method: string; headers: Record<string, string>; body: any };

type Refusal = { status: number; body: unknown; times?: number };

function refused(refuse: Record<string, Refusal> | undefined, method: string | undefined): Response | undefined {
  const r = method ? refuse?.[method] : undefined;
  if (!r || (r.times !== undefined && r.times-- <= 0)) return undefined;
  const text = typeof r.body === "string";
  return new Response(text ? (r.body as string) : JSON.stringify(r.body), { status: r.status, headers: { "content-type": text ? "text/plain" : "application/json" } });
}

function fakeNamespace(o: { bootSteps?: number; exitCode?: number; existing?: boolean; refuse?: Record<string, Refusal> } = {}) {
  const calls: Call[] = [];
  const instances = new Map<string, { status: string; labels: { name: string; value: string }[]; describes: number }>();
  if (o.existing) instances.set("old1", { status: "RUNNING", labels: [{ name: "dorks-box", value: "s1" }], describes: 99 });
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body });
    const method = url.split("/").pop();
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    // A call Namespace refuses, as its API answers: Connect's {code, message} JSON, or a proxy's plain text. `times`: only the first N.
    const no = refused(o.refuse, method);
    if (no) return no;
    if (method === "ListInstances") return json({ instances: [...instances.entries()].map(([instanceId, i]) => ({ instanceId, status: i.status, labels: i.labels })) });
    if (method === "CreateInstance") {
      instances.set("inst1", { status: "CREATING", labels: body.labels, describes: 0 });
      return json({ metadata: { instanceId: "inst1", status: "CREATING" }, instanceUrl: "https://cloud.namespace.so/i/inst1" });
    }
    if (method === "DescribeInstance") {
      const i = instances.get(body.instanceId);
      if (!i) return json({ code: "not_found", message: "instance not found" }, 404);
      i.describes++;
      if (i.status === "CREATING" && i.describes > (o.bootSteps ?? 1)) i.status = "RUNNING";
      return json({ metadata: { instanceId: body.instanceId, status: i.status }, extendedMetadata: i.status === "RUNNING" ? { commandServiceEndpoint: "cmd.us.namespaceapis.com" } : {} });
    }
    if (method === "RunCommandSync") return json({ exitCode: o.exitCode ?? 0, stdout: btoa("started"), stderr: btoa("line1\nnpm broke") });
    if (method === "DestroyInstance") {
      if (!instances.has(body.instanceId)) return json({ code: "not_found", message: "gone" }, 404);
      instances.get(body.instanceId)!.status = "DESTROYED";
      return json({});
    }
    return json({ code: "unimplemented", message: method }, 501);
  }) as typeof globalThis.fetch;
  return { fetch, calls, instances };
}

const CREATE = { name: "s1", initCommand: "dorks-bridge", generation: 2, env: { DORK_ID: "s1", BRIDGE_SECRET: "sek", DORKS_WORKER_URL: "https://w.example" } };

function box(f: ReturnType<typeof fakeNamespace>, stages: string[] = [], clock?: { now: number }) {
  return namespaceMacBox({
    token: "ns-token",
    scope: "dorks-cloud:org1",
    maxDurationMs: 2 * 3600_000,
    fetch: f.fetch,
    sleep: async (ms) => void (clock && (clock.now += ms)),
    now: () => clock?.now ?? Date.UTC(2026, 11, 11, 12),
    bootstrap: async () => ({ bridgeUrl: "https://w.example/v1/bridge-bundle/abc?sig=x", bridgeSha256: "f".repeat(64) }),
    onStage: (s) => void stages.push(s),
  });
}

describe("namespaceMacBox", () => {
  it("creates a macOS instance with a deadline, waits for it, bootstraps the bridge and reports its stages", async () => {
    const f = fakeNamespace({ bootSteps: 2 });
    const stages: string[] = [];
    const allocated: string[] = [];
    const { id } = await box(f, stages).createFromSnapshot("", { ...CREATE, onAllocated: async (b) => (allocated.push(b), true) });
    expect(id).toBe("ns:inst1");
    expect(allocated).toEqual(["ns:inst1"]);
    expect(stages).toEqual(["requesting", "booting", "installing", "starting"]);
    const create = f.calls.find((c) => c.url.endsWith("/CreateInstance"))!;
    expect(create.url).toBe("https://us.compute.namespaceapis.com/namespace.cloud.compute.v1beta.ComputeService/CreateInstance");
    expect(create.method).toBe("POST");
    expect(create.headers.authorization).toBe("Bearer ns-token");
    expect(create.headers["connect-protocol-version"]).toBe("1");
    expect(create.body.shape).toMatchObject({
      ...MAC_SHAPE,
      selectors: [
        { name: "macos.version", value: "26.x" },
        { name: "image.with", value: "xcode-26" },
      ],
    });
    expect(create.body.deadline).toBe("2026-12-11T14:00:00.000Z");
    expect(create.body.labels).toEqual([
      { name: "dorks-scope", value: "dorks-cloud:org1" },
      { name: "dorks-box", value: "s1" },
      { name: "dorks-gen", value: "2" },
    ]);
    const run = f.calls.find((c) => c.url.endsWith("/RunCommandSync"))!;
    expect(run.url).toBe("https://cmd.us.namespaceapis.com/namespace.cloud.compute.v1beta.CommandService/RunCommandSync");
    expect(run.body.instanceId).toBe("inst1");
    expect(run.body.command.command).toEqual(["/bin/bash", "-c", MAC_BOOTSTRAP]);
    const env = Object.fromEntries(run.body.command.envVars.map((v: { name: string; value: string }) => [v.name, v.value]));
    expect(env).toMatchObject({ DORK_ID: "s1", BRIDGE_SECRET: "sek", DORKS_BRIDGE_URL: "https://w.example/v1/bridge-bundle/abc?sig=x", DORKS_BRIDGE_SHA256: "f".repeat(64) });
  });

  it("adopts the instance a retried create already made (same scope, box and generation)", async () => {
    const f = fakeNamespace({ existing: true });
    const { id } = await box(f).createFromSnapshot("", CREATE);
    expect(id).toBe("ns:old1");
    expect(f.calls.some((c) => c.url.endsWith("/CreateInstance"))).toBe(false);
    const list = f.calls.find((c) => c.url.endsWith("/ListInstances"))!;
    expect(list.body.labelFilter).toContainEqual({ name: "dorks-gen", value: "2", op: "EQUAL" });
  });

  it("skips the bootstrap of a superseded create", async () => {
    const f = fakeNamespace();
    await box(f).createFromSnapshot("", { ...CREATE, onAllocated: async () => false });
    expect(f.calls.some((c) => c.url.endsWith("/RunCommandSync"))).toBe(false);
  });

  it("fails with the end of the setup's stderr when the bootstrap exits non-zero", async () => {
    const f = fakeNamespace({ exitCode: 3 });
    await expect(box(f).createFromSnapshot("", CREATE)).rejects.toThrow(/exit 3.*npm broke/);
  });

  it("destroys the VM on pause and delete, and a destroyed one is not found on resume (the lifecycle replaces it)", async () => {
    const f = fakeNamespace();
    const b = box(f);
    const { id } = await b.createFromSnapshot("", CREATE);
    await b.resume(id);
    await b.pause(id);
    expect(f.calls.filter((c) => c.url.endsWith("/DestroyInstance")).map((c) => c.body)).toEqual([{ instanceId: "inst1", reason: "Dorks: the worker went to sleep" }]);
    await expect(b.resume(id)).rejects.toBeInstanceOf(BoxNotFoundError);
    // Idempotent: deleting what is gone is fine.
    f.instances.delete("inst1");
    await b.delete(id);
    await expect(b.resume(id)).rejects.toBeInstanceOf(BoxNotFoundError);
  });

  it("names its boxes ns:<instance> and refuses others", () => {
    expect(instanceOf(nsBoxId("abc"))).toBe("abc");
    expect(() => instanceOf("mac:x:y")).toThrow(BoxNotFoundError);
  });

  it("surfaces Connect errors without the response body", async () => {
    const fetch = (async () => new Response(JSON.stringify({ code: "permission_denied", message: "token lacks scope", details: [{ secret: "x" }] }), { status: 403 })) as typeof globalThis.fetch;
    const b = namespaceMacBox({ token: "t", scope: "s", maxDurationMs: 1, fetch, bootstrap: async () => ({ bridgeUrl: "" }) });
    const err = await b.createFromSnapshot("", CREATE).catch((e) => e);
    expect(err).toBeInstanceOf(NamespaceError);
    expect(err).toMatchObject({ status: 403, code: "permission_denied", message: "namespace: token lacks scope" });
  });
});

// What the first Mac worker in production met (2026-12-12): a token made with the grant Namespace's own docs show for a CLI token
// (create, get, list, destroy). CreateInstance and DescribeInstance worked, the VM booted, and the command service refused the setup.
const DENIED = { status: 403, body: { code: "permission_denied", message: "access denied (rid=0example0request0id0)" } };

describe("a Mac that does not start", () => {
  it("names the call Namespace refused, so a token without exec reads as a missing action and not as a bad token", async () => {
    const f = fakeNamespace({ refuse: { RunCommandSync: DENIED } });
    const stages: string[] = [];
    const e = await box(f, stages)
      .createFromSnapshot("", CREATE)
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NamespaceError);
    expect(e).toMatchObject({ status: 403, code: "permission_denied", method: "RunCommandSync" });
    // The VM was made and booted before the refusal: it stops at "installing", and the caller destroys it.
    expect(stages).toEqual(["requesting", "booting", "installing"]);
    expect(f.calls.filter((c) => c.url.endsWith("/RunCommandSync"))).toHaveLength(1); // a refusal is not tried again
    const said = describeNamespaceFailure(e as NamespaceError);
    expect(said).toMatchObject({ kind: "grant", final: true });
    expect(said.reason).toBe('Namespace would not let Dorks run commands on the Mac (access denied (rid=0example0request0id0)): the token is missing the instance "exec" action.');
    expect(said.action).toContain("Settings › Connections › Mac Workers");
  });

  it("says which action is missing for each call a token can be refused", () => {
    const denied = (method: string) => describeNamespaceFailure(new NamespaceError("namespace: access denied", 403, "permission_denied", method)).reason;
    expect(denied("CreateInstance")).toContain('create the Mac (access denied): the token is missing the instance "create" action');
    expect(denied("DescribeInstance")).toContain('"get" action');
    expect(denied("DestroyInstance")).toContain('"destroy" action');
    expect(denied("GetVNCConfig")).toContain('"dial_host" action');
    expect(denied("SomethingNew")).toContain("missing an instance action Mac workers need");
  });

  it("tells an expired, revoked or malformed token from a missing action, a quota, a region and an outage", () => {
    const of = (message: string, status: number, code: string, method = "CreateInstance") => describeNamespaceFailure(new NamespaceError(`namespace: ${message}`, status, code, method));
    // As Namespace answers them (probed unauthenticated, 2026-12-12): a malformed token is a 400 invalid_argument, not a 401.
    expect(of("invalid token format: invalid ID format (rid=abc)", 400, "invalid_argument")).toMatchObject({ kind: "token", final: true });
    expect(of("invalid tenant credentials: token is malformed", 401, "unauthenticated")).toMatchObject({ kind: "token", final: true });
    expect(of("invalid token format", 401, "unauthenticated", "RunCommandSync").action).toContain("Connect a new one");
    expect(of("workspace is out of resources", 429, "resource_exhausted")).toMatchObject({ kind: "quota", final: true });
    expect(of("unknown region zz", 400, "invalid_argument")).toMatchObject({ kind: "region", final: true });
    expect(of("platform macos is not allowed", 400, "failed_precondition")).toMatchObject({ kind: "plan", final: true });
    expect(of("shape is not valid", 400, "invalid_argument")).toMatchObject({ kind: "config", final: true });
    expect(of("fetch failed", 0, "unavailable")).toMatchObject({ kind: "unreachable", final: false });
    expect(of("internal", 500, "internal")).toMatchObject({ kind: "other", final: false });
  });

  it("on Dorks' own account, offers nothing the member cannot do", () => {
    const hosted = describeNamespaceFailure(new NamespaceError("namespace: access denied", 403, "permission_denied", "RunCommandSync"), false);
    expect(hosted.action).not.toContain("Mac Workers");
    expect(hosted.action).toContain("try again later");
  });

  it("gives the setup command the system's PATH, which Namespace's command service leaves out on macOS", async () => {
    const f = fakeNamespace();
    await box(f).createFromSnapshot("", CREATE);
    const run = f.calls.find((c) => c.url.endsWith("/RunCommandSync"))!;
    const env = Object.fromEntries((run.body.command.envVars as { name: string; value: string }[]).map((v) => [v.name, v.value]));
    expect(env.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin:/opt/nsc/bin");
    // The script itself does not trust the PATH or HOME it is given either.
    expect(MAC_BOOTSTRAP.split("\n").slice(0, 4).join("\n")).toContain('export PATH="/usr/bin:/bin:/usr/sbin:/sbin:');
    expect(MAC_BOOTSTRAP).toContain('export HOME="${HOME:-');
  });

  it("waits out a command service that is not up yet when the VM turns RUNNING, then sets the Mac up", async () => {
    const f = fakeNamespace({ refuse: { RunCommandSync: { status: 503, body: "upstream connect error", times: 2 } } });
    const stages: string[] = [];
    await box(f, stages, { now: Date.UTC(2026, 11, 12, 9) }).createFromSnapshot("", CREATE);
    expect(f.calls.filter((c) => c.url.endsWith("/RunCommandSync"))).toHaveLength(3);
    expect(stages.at(-1)).toBe("starting");
  });

  it("gives up on a command service that stays down after a minute", async () => {
    const f = fakeNamespace({ refuse: { RunCommandSync: { status: 503, body: "upstream connect error" } } });
    const e = await box(f, [], { now: Date.UTC(2026, 11, 12, 9) })
      .createFromSnapshot("", CREATE)
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 503, method: "RunCommandSync" });
    expect(describeNamespaceFailure(e as NamespaceError)).toMatchObject({ kind: "other", final: false });
    expect(f.calls.filter((c) => c.url.endsWith("/RunCommandSync")).length).toBeGreaterThan(5);
  });

  it("says the Mac did not boot when it never turns RUNNING", async () => {
    const f = fakeNamespace({ bootSteps: 1e9 });
    const stages: string[] = [];
    const e = await box(f, stages, { now: Date.UTC(2026, 11, 12, 9) })
      .createFromSnapshot("", CREATE)
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "deadline_exceeded", method: "boot" });
    expect(stages).toEqual(["requesting", "booting"]);
    expect(describeNamespaceFailure(e as NamespaceError)).toMatchObject({ kind: "boot", reason: "The Mac did not finish booting in time." });
  });

  it("says what the setup printed when it exits non-zero", async () => {
    const e = await box(fakeNamespace({ exitCode: 7 }))
      .createFromSnapshot("", CREATE)
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ method: "setup" });
    expect(describeNamespaceFailure(e as NamespaceError)).toMatchObject({ kind: "setup", final: false, reason: "The Mac booted, but setting it up failed: exit 7, line1 npm broke." });
  });

  it("does not take a path that does not exist for an instance that is gone", async () => {
    // Namespace answers an unknown method with a plain-text 404; only Connect's JSON not_found means the instance is gone.
    const f = fakeNamespace({ refuse: { DescribeInstance: { status: 404, body: "404 page not found" } } });
    const b = box(f);
    const e = await b.resume(nsBoxId("inst1")).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NamespaceError);
    expect(e).not.toBeInstanceOf(BoxNotFoundError);
    expect(e).toMatchObject({ status: 404, code: "unimplemented", method: "DescribeInstance" });
    await expect(box(fakeNamespace()).resume(nsBoxId("never"))).rejects.toBeInstanceOf(BoxNotFoundError); // {code: "not_found"}: gone
  });
});

describe("a Namespace token", () => {
  it("is read from what nsc prints: --output token and --token_file write JSON, not the bare token", () => {
    // nsc's printTokenJSON (internal/cli/cmd/token/token.go): json.MarshalIndent of {"bearer_token": ...}.
    expect(parseNamespaceToken('{\n  "bearer_token": "nsrt_abc.DEF-123"\n}\n')).toBe("nsrt_abc.DEF-123");
    expect(parseNamespaceToken('Created token dorks\n{ "bearer_token": "nsrt_abc" }')).toBe("nsrt_abc");
    expect(parseNamespaceToken("  nsrt_abc123  \n")).toBe("nsrt_abc123");
    expect(parseNamespaceToken("Token ID: tok_1\n\nBearer Token: nsrt_xyz\n")).toBe("nsrt_xyz");
  });

  it("is refused when there is none in it: saving a brace as the token is how the last line of nsc's JSON was stored", () => {
    expect(parseNamespaceToken("")).toBeNull();
    expect(parseNamespaceToken("}")).toBeNull();
    expect(parseNamespaceToken('{ "token_id": "tok_1" }')).toBeNull();
    expect(parseNamespaceToken('{ "bearer_token": "has spaces" }')).toBeNull();
  });

  it("is made with every instance action the code calls, for a year, and the command shown to a member is the one Connect runs", () => {
    expect(NAMESPACE_TOKEN_GRANT.actions).toEqual(expect.arrayContaining(["create", "get", "list", "destroy", "exec", "dial_host"]));
    const args = nscTokenCreateArgs("dorks-mac-workers");
    expect(args.slice(0, 2)).toEqual(["token", "create"]);
    expect(args[args.indexOf("--expires_in") + 1]).toBe("365d"); // without it a token lasts 24 hours
    expect(JSON.parse(args[args.indexOf("--grant") + 1]!)).toEqual(NAMESPACE_TOKEN_GRANT);
    expect(nscTokenCreateCommand()).toBe(
      `nsc token create --name dorks-mac-workers --expires_in 365d --output token --grant '{"resource_type":"instance","resource_id":"*","actions":["create","get","list","destroy","refresh","exec","dial_host","ssh","wait"]}'`,
    );
  });

  it("goes out as a bearer on every call, to the region's host and to the instance's own command endpoint", async () => {
    const f = fakeNamespace();
    const c = namespaceClient({ token: "nsrt_abc", region: "eu", fetch: f.fetch });
    await c.listInstances({ "dorks-check": "1" });
    await c.runCommand("https://cmd.eu.namespaceapis.com/", "inst1", ["uname"]);
    expect(f.calls.map((x) => x.url)).toEqual([
      "https://eu.compute.namespaceapis.com/namespace.cloud.compute.v1beta.ComputeService/ListInstances",
      "https://cmd.eu.namespaceapis.com/namespace.cloud.compute.v1beta.CommandService/RunCommandSync",
    ]);
    for (const x of f.calls) expect(x.headers.authorization).toBe("Bearer nsrt_abc");
    expect(f.calls[0]!.body).toEqual({ maxEntries: "50", labelFilter: [{ name: "dorks-check", value: "1", op: "EQUAL" }] });
    expect(f.calls[1]!.body).toEqual({ instanceId: "inst1", command: { command: ["uname"], envVars: [] } });
  });
});

describe("MAC_BOOTSTRAP", () => {
  it("keeps the bridge secret out of the launchd job's environment and starts the bridge as a job", () => {
    expect(MAC_BOOTSTRAP).toContain("BRIDGE_SECRET_FILE=");
    expect(MAC_BOOTSTRAP).not.toMatch(/echo .*export .*BRIDGE_SECRET='/);
    expect(MAC_BOOTSTRAP).toContain("launchctl submit -l dorks.bridge");
    expect(MAC_BOOTSTRAP).toContain("DORKS_RUNTIME=mac");
    expect(MAC_BOOTSTRAP).toContain("${DORKS_BRIDGE_SHA256:-}");
  });
});

describe("runcloudClient", () => {
  function xcodeResponse(url: string, method: string): Response | null {
    if (url.endsWith("/run-cloud/xcode/builds/source-upload")) return Response.json({ url: "https://up/src", headers: { "x-src": "1" } });
    if (url.endsWith("/run-cloud/xcode/builds") && method === "POST")
      return Response.json({
        id: "xcb_1",
        status: "queued",
        artifact: { kind: "simulator-app", filename: "App.tar.gz", contentType: "application/gzip", byteSize: null, available: false, assetId: null, downloadUrl: null },
      });
    if (url.endsWith("/run-cloud/xcode/builds/xcb_1"))
      return Response.json({
        id: "xcb_1",
        status: "staged",
        zone: "us-east-1",
        artifact: { kind: "simulator-app", filename: "App.tar.gz", contentType: "application/gzip", byteSize: 100, available: false, installable: true, assetId: "ast_1", downloadUrl: null },
      });
    if (url.includes("/run-cloud/xcode/builds/xcb_1/logs")) return Response.json({ text: "BUILD SUCCEEDED\n", nextOffset: 16, complete: true, source: "live" });
    if (url.includes("/run-cloud/xcode/builds?limit="))
      return Response.json({
        items: [
          {
            id: "xcb_1",
            status: "succeeded",
            artifact: { kind: "simulator-app", filename: "App.tar.gz", contentType: "application/gzip", byteSize: 100, available: true, assetId: "ast_1", downloadUrl: null },
          },
        ],
      });
    return null;
  }

  function fakeRunCloud() {
    const calls: Call[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const xcode = xcodeResponse(url, method);
      if (xcode) return xcode;
      if (url.endsWith("/run-cloud/ios/gone") && method === "DELETE") return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      if (url.endsWith("/run-cloud/ios") && method === "POST") {
        const body = JSON.parse(String(init?.body));
        if (body.tokenCanEndSession === false && url.includes("old")) return new Response(JSON.stringify({ code: "token_can_end_session_unsupported", message: "no" }), { status: 400 });
        return Response.json({ id: "ios_1", status: "active", url: "https://run.cloud/viewer#t" });
      }
      if (url.endsWith("/run-cloud/assets/uploads")) return Response.json({ asset: { id: "a1" }, upload: { url: "https://up", headers: {} } });
      if (method === "DELETE") return Response.json({});
      return new Response(JSON.stringify({ message: "nope" }), { status: 400 });
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  }

  it("creates a session with both timeouts and a viewer link that cannot end it, with the key as a bearer", async () => {
    const f = fakeRunCloud();
    const rc = runcloudClient({ apiKey: "rc_key", fetch: f.fetch });
    const s = await rc.createIos({ displayName: "dorks s1", inactivityTimeout: "10m", hardTimeout: "60m" });
    expect(s.id).toBe("ios_1");
    expect(f.calls[0]).toMatchObject({
      url: "https://api.run.cloud/run-cloud/ios",
      method: "POST",
      body: { model: "iphone", displayName: "dorks s1", inactivityTimeout: "10m", hardTimeout: "60m", tokenCanEndSession: false },
    });
    expect(f.calls[0]!.headers.authorization).toBe("Bearer rc_key");
  });

  it("retries without tokenCanEndSession when a host cannot enforce it", async () => {
    const f = fakeRunCloud();
    const rc = runcloudClient({ apiKey: "k", baseUrl: "https://old.run.cloud", fetch: f.fetch });
    await rc.createIos({ displayName: "d", inactivityTimeout: "10m", hardTimeout: "60m" });
    expect(f.calls.map((c) => c.body?.tokenCanEndSession)).toEqual([false, undefined]);
  });

  it("deletes idempotently (gone is done) and reserves app assets for installs", async () => {
    const f = fakeRunCloud();
    const rc = runcloudClient({ apiKey: "k", fetch: f.fetch });
    await rc.deleteIos("gone");
    await rc.deleteIos("ios_1");
    const asset = await rc.prepareAsset({ filename: "app.tar.gz", byteSize: 3, md5: "d41d8cd98f00b204e9800998ecf8427e" });
    expect(asset.upload?.url).toBe("https://up");
    expect(f.calls.at(-1)!.body).toMatchObject({ filename: "app.tar.gz", byteSize: 3, checksum: { algorithm: "md5", value: "d41d8cd98f00b204e9800998ecf8427e" } });
    await expect(rc.getIos("x")).rejects.toBeInstanceOf(RunCloudError);
  });

  it("prepares, starts, polls, lists and reads logs for remote Xcode simulator builds and places sessions near them", async () => {
    const f = fakeRunCloud();
    const rc = runcloudClient({ apiKey: "k", fetch: f.fetch });
    const submit = {
      request: { sdk: "iphonesimulator", simulatorArchitecture: "arm64", reactNative: { expoAppDir: "apps/mobile" } },
      sourceUpload: { filename: "source.tar.gz", byteSize: 123, sha256: "a".repeat(64) },
    };
    const prep = await rc.prepareXcodeSourceUpload(submit, "idem-1");
    expect(prep).toEqual({ url: "https://up/src", headers: { "x-src": "1" } });
    expect(f.calls[0]!.headers["idempotency-key"]).toBe("idem-1");
    const created = await rc.createXcodeBuild(submit, "idem-1");
    expect(created.id).toBe("xcb_1");
    const got = await rc.getXcodeBuild("xcb_1");
    expect(got.artifact.installable).toBe(true);
    expect(got.artifact.assetId).toBe("ast_1");
    const logs = await rc.xcodeBuildLogs("xcb_1");
    expect(logs.text).toContain("BUILD SUCCEEDED");
    const listed = await rc.listXcodeBuilds(10);
    expect(listed.items).toHaveLength(1);
    await rc.createIos({ displayName: "d", inactivityTimeout: "10m", hardTimeout: "60m", placementAssetId: "ast_1", zone: "us-east-1", installAssets: ["ast_1"] });
    expect(f.calls.at(-1)!.body).toMatchObject({ placementAssetId: "ast_1", zone: "us-east-1", installAssets: ["ast_1"] });
  });
});
