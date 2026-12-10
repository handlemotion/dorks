import { describe, expect, it } from "vite-plus/test";
import { CARD_TTL_MS, FAILED_TTL_MS, guardUrl, isPrivateIp, linkCard, LinkError, parseMeta, unfurl, type UnfurlDeps } from "../../src/runtime/linkCards";

const PUBLIC = "93.184.215.14";

/** A fake web: pages by URL (a Response, or a function of the request), names by host. Records every fetch. */
function web(pages: Record<string, Response | (() => Response)>, names: Record<string, string[]> = {}) {
  // A Response's body reads once: one that is fetched again (the cache tests) is written as a function.
  const fetched: string[] = [];
  const deps: UnfurlDeps = {
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      const page = pages[url];
      if (!page) return new Response("not here", { status: 404 });
      return typeof page === "function" ? page() : page;
    }) as typeof fetch,
    resolve: async (host) => names[host] ?? [PUBLIC],
  };
  return { deps, fetched };
}

const html = (head: string, type = "text/html; charset=utf-8") =>
  new Response(`<!doctype html><html><head>${head}</head><body>${"x".repeat(100)}</body></html>`, { headers: { "content-type": type } });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

describe("link cards: the guard", () => {
  it("knows private, loopback, link-local and reserved addresses, in both families", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1"])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "2001:db8::1", "2002:7f00:1::", "64:ff9b::7f00:1", "ff02::1", "[::1]"])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "93.184.215.14", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(isPrivateIp(ip), ip).toBe(false);
    expect(isPrivateIp("not an address")).toBe(true);
  });

  it("refuses non-web URLs as the caller's mistake, and private hosts, other ports and credentials as unreadable", () => {
    for (const bad of ["", "javascript:alert(1)", "file:///etc/passwd", "ftp://example.com/", "not a url"]) expect(() => guardUrl(bad), bad).toThrow(LinkError);
    expect(() => guardUrl("https://" + "a".repeat(2001) + ".com")).toThrow(LinkError);
    // The URL parser normalizes the tricky spellings of 127.0.0.1 before the check sees them.
    for (const blocked of [
      "http://localhost/",
      "http://LOCALHOST./",
      "http://app.localhost/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://printer.local/",
      "http://intranet/",
      "http://db.internal/",
      "https://example.com:8443/",
      "https://user:pw@example.com/",
    ])
      expect(() => guardUrl(blocked), blocked).toThrow(/private|public internet|port|password|loopback/);
    expect(guardUrl("https://github.com/acme/shop/pull/12").hostname).toBe("github.com");
  });
});

describe("link cards: reading a page", () => {
  it("reads Open Graph first, then Twitter, then the plain title and description, decoding entities", () => {
    const base = new URL("https://example.com/post/1");
    const meta = parseMeta(
      `<title>Plain &amp; simple</title><meta name="description" content="plain"><meta property="og:title" content="The &quot;real&quot; title"><meta name='twitter:description' content='From &#x1F600; twitter'><meta content="/img/card.png" property="og:image"><meta property="og:site_name" content="Example">`,
      base,
    );
    expect(meta).toEqual({ title: 'The "real" title', description: "From 😀 twitter", image: "https://example.com/img/card.png", siteName: "Example" });
    expect(parseMeta('<meta property="og:description" content="a &amp;quot;dork&amp;quot;">', base).description).toBe('a "dork"');
    expect(parseMeta("<title> Only\n a   title </title>", base)).toEqual({ title: "Only a title", description: undefined, image: undefined, siteName: undefined });
  });

  it("keeps only an https image on a public host, and ignores tags after the head", () => {
    const base = new URL("https://example.com/");
    expect(parseMeta('<meta property="og:image" content="http://example.com/a.png">', base).image).toBeUndefined();
    expect(parseMeta('<meta property="og:image" content="https://127.0.0.1/a.png">', base).image).toBeUndefined();
    expect(parseMeta('<meta property="og:image" content="javascript:alert(1)">', base).image).toBeUndefined();
    expect(parseMeta('</head><meta property="og:title" content="body">', base).title).toBeUndefined();
  });

  it("unfurls a page into a card", async () => {
    const { deps } = web({
      "https://github.com/acme/shop/pull/12": html(
        '<meta property="og:title" content="Fix the login redirect by ada · Pull Request #12 · acme/shop"><meta property="og:image" content="https://opengraph.githubassets.com/x/acme/shop/pull/12">',
      ),
    });
    const { card, reason } = await unfurl("https://github.com/acme/shop/pull/12", deps);
    expect(reason).toBeUndefined();
    expect(card).toEqual({
      url: "https://github.com/acme/shop/pull/12",
      domain: "github.com",
      title: "Fix the login redirect by ada · Pull Request #12 · acme/shop",
      image: "https://opengraph.githubassets.com/x/acme/shop/pull/12",
      unfurled: true,
    });
  });

  it("follows redirects by hand and checks every hop: a public link that redirects inside is refused before it is fetched", async () => {
    const { deps, fetched } = web({ "https://short.example/x": redirect("http://169.254.169.254/latest/meta-data/") });
    const { card, reason } = await unfurl("https://short.example/x", deps);
    expect(card).toEqual({ url: "https://short.example/x", domain: "short.example", unfurled: false });
    expect(reason).toMatch(/private/);
    expect(fetched).toEqual(["https://short.example/x"]);
  });

  it("refuses a name that resolves to a private address (DNS), before fetching it", async () => {
    const { deps, fetched } = web({ "https://rebind.example/": html("<title>secret</title>") }, { "rebind.example": ["8.8.8.8", "127.0.0.1"] });
    const { card, reason } = await unfurl("https://rebind.example/", deps);
    expect(card.unfurled).toBe(false);
    expect(reason).toMatch(/private address/);
    expect(fetched).toEqual([]);
    const none = await unfurl("https://nowhere.example/", web({}, { "nowhere.example": [] }).deps);
    expect(none.reason).toMatch(/does not resolve/);
  });

  it("falls back for an error page, a sign-in wall, a non-HTML file, too many redirects and an empty head", async () => {
    const cases: [Record<string, Response>, RegExp][] = [
      [{ "https://a.example/": new Response("gone", { status: 404 }) }, /answered 404/],
      [{ "https://a.example/": redirect("/login?return_to=%2F") }, /sign-in/],
      [{ "https://a.example/": new Response("%PDF", { headers: { "content-type": "application/pdf" } }) }, /not a web page \(application\/pdf\)/],
      [{ "https://a.example/": redirect("https://a.example/") }, /too many/],
      [{ "https://a.example/": html("") }, /no title/],
    ];
    for (const [pages, why] of cases) {
      const { card, reason } = await unfurl("https://a.example/", web(pages).deps);
      expect(card, String(why)).toEqual({ url: "https://a.example/", domain: "a.example", unfurled: false });
      expect(reason).toMatch(why);
    }
  });

  it("never puts a user name or password in a fallback card", async () => {
    const { card } = await unfurl("https://ada:secret@example.com/x", web({}).deps);
    expect(card.url).toBe("https://example.com/x");
  });

  it("reads no further than the end of the head", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new TextEncoder().encode(pulled === 1 ? '<head><meta property="og:title" content="Big"></head>' : "x".repeat(64 * 1024)));
        if (pulled > 100) c.close();
      },
    });
    const { card } = await unfurl("https://big.example/", web({ "https://big.example/": () => new Response(body, { headers: { "content-type": "text/html" } }) }).deps);
    expect(card.title).toBe("Big");
    expect(pulled).toBeLessThan(4);
  });
});

/** Enough of D1 for link_cards: one table keyed by (org, url). */
function fakeDb() {
  const rows = new Map<string, { card: string; unfurled: number; fetched_at: number }>();
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => rows.get(`${args[0]}|${args[1]}`) ?? null,
    run: async () => {
      if (sql.startsWith("insert")) rows.set(`${args[0]}|${args[1]}`, { card: args[2] as string, unfurled: args[3] as number, fetched_at: args[4] as number });
      return {};
    },
  });
  return { rows, DB: { prepare: (sql: string) => stmt(sql), batch: async (s: { run: () => Promise<unknown> }[]) => Promise.all(s.map((x) => x.run())) } as never };
}

describe("link cards: the org's cache", () => {
  it("reads a page once a day per org, whatever its #fragment, and an unreadable one again after an hour", async () => {
    const db = fakeDb();
    const { deps, fetched } = web({ "https://docs.example/guide": () => html("<title>Guide</title>") });
    const t0 = 1_000_000;
    const first = await linkCard(db, "org1", "https://docs.example/guide#setup", deps, t0);
    expect(first.card).toMatchObject({ url: "https://docs.example/guide#setup", title: "Guide", unfurled: true });
    const again = await linkCard(db, "org1", "https://docs.example/guide", deps, t0 + CARD_TTL_MS - 1);
    expect(again.card.url).toBe("https://docs.example/guide");
    expect(fetched).toHaveLength(1);
    await linkCard(db, "org2", "https://docs.example/guide", deps, t0);
    expect(fetched).toHaveLength(2);
    await linkCard(db, "org1", "https://docs.example/guide", deps, t0 + CARD_TTL_MS);
    expect(fetched).toHaveLength(3);

    const down = await linkCard(db, "org1", "https://down.example/", deps, t0);
    expect(down.reason).toMatch(/404/);
    expect((await linkCard(db, "org1", "https://down.example/", deps, t0 + FAILED_TTL_MS - 1)).reason).toMatch(/404/);
    await linkCard(db, "org1", "https://down.example/", deps, t0 + FAILED_TTL_MS);
    expect(fetched.filter((u) => u === "https://down.example/")).toHaveLength(2);
  });

  it("keeps no user name or password in D1, and still refuses to read such a link", async () => {
    const db = fakeDb();
    const { deps, fetched } = web({ "https://example.com/x": () => html("<title>X</title>") });
    const { card, reason } = await linkCard(db, "org1", "https://ada:secret@example.com/x", deps, 1);
    expect(card).toEqual({ url: "https://example.com/x", domain: "example.com", unfurled: false });
    expect(reason).toMatch(/password/);
    expect(fetched).toEqual([]);
    expect([...db.rows.keys()]).toEqual(["org1|https://example.com/x"]);
    expect(JSON.stringify([...db.rows.values()])).not.toContain("secret");
  });

  it("refuses a URL that is not a web link", async () => {
    await expect(linkCard(fakeDb(), "org1", "javascript:alert(1)", web({}).deps)).rejects.toThrow(LinkError);
    await expect(linkCard(fakeDb(), "org1", "", web({}).deps)).rejects.toThrow(LinkError);
  });
});
