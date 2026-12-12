import { describe, expect, it } from "vite-plus/test";
import { CARD_TTL_MS, FAILED_TTL_MS, guardUrl, isPrivateIp, linkCard, LinkError, MAX_ICON_BYTES, MAX_IMAGE_BYTES, parseMeta, pngFromIco, unfurl, type UnfurlDeps } from "../../src/runtime/linkCards";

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
    expect(meta).toEqual({ title: 'The "real" title', description: "From 😀 twitter", imageSrc: "https://example.com/img/card.png", siteName: "Example" });
    expect(parseMeta('<meta property="og:description" content="a &amp;quot;dork&amp;quot;">', base).description).toBe('a "dork"');
    expect(parseMeta("<title> Only\n a   title </title>", base)).toEqual({ title: "Only a title", description: undefined, imageSrc: undefined, siteName: undefined });
  });

  it("keeps only an https image on a public host, and ignores tags after the head", () => {
    const base = new URL("https://example.com/");
    expect(parseMeta('<meta property="og:image" content="http://example.com/a.png">', base).imageSrc).toBeUndefined();
    expect(parseMeta('<meta property="og:image" content="https://127.0.0.1/a.png">', base).imageSrc).toBeUndefined();
    expect(parseMeta('<meta property="og:image" content="javascript:alert(1)">', base).imageSrc).toBeUndefined();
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
      imageSrc: "https://opengraph.githubassets.com/x/acme/shop/pull/12",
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

/** A dork sharing a link: its pictures are "kept" under a fixed id. */
const SHARE = { keep: async () => "f".repeat(32) };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const png = (type = "image/png", body: BodyInit = PNG) => new Response(body, { headers: { "content-type": type } });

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
    const first = await linkCard(db as never, "org1", "https://docs.example/guide#setup", { ...SHARE, deps, now: t0 });
    expect(first.card).toMatchObject({ url: "https://docs.example/guide#setup", title: "Guide", unfurled: true });
    const again = await linkCard(db as never, "org1", "https://docs.example/guide", { ...SHARE, deps, now: t0 + CARD_TTL_MS - 1 });
    expect(again.card.url).toBe("https://docs.example/guide");
    expect(fetched).toHaveLength(1);
    await linkCard(db as never, "org2", "https://docs.example/guide", { ...SHARE, deps, now: t0 });
    expect(fetched).toHaveLength(2);
    await linkCard(db as never, "org1", "https://docs.example/guide", { ...SHARE, deps, now: t0 + CARD_TTL_MS });
    expect(fetched).toHaveLength(3);

    const down = await linkCard(db as never, "org1", "https://down.example/", { ...SHARE, deps, now: t0 });
    expect(down.reason).toMatch(/404/);
    expect((await linkCard(db as never, "org1", "https://down.example/", { ...SHARE, deps, now: t0 + FAILED_TTL_MS - 1 })).reason).toMatch(/404/);
    await linkCard(db as never, "org1", "https://down.example/", { ...SHARE, deps, now: t0 + FAILED_TTL_MS });
    expect(fetched.filter((u) => u === "https://down.example/")).toHaveLength(2);
  });

  it("keeps no user name or password in D1, and still refuses to read such a link", async () => {
    const db = fakeDb();
    const { deps, fetched } = web({ "https://example.com/x": () => html("<title>X</title>") });
    const { card, reason } = await linkCard(db as never, "org1", "https://ada:secret@example.com/x", { ...SHARE, deps, now: 1 });
    expect(card).toEqual({ url: "https://example.com/x", domain: "example.com", unfurled: false });
    expect(reason).toMatch(/password/);
    expect(fetched).toEqual([]);
    expect([...db.rows.keys()]).toEqual(["org1|https://example.com/x"]);
    expect(JSON.stringify([...db.rows.values()])).not.toContain("secret");
  });

  it("a viewer reads what was kept, whatever its age, and reads a link no one shared without fetching its picture", async () => {
    const db = fakeDb();
    const { deps, fetched } = web({ "https://docs.example/a": () => html('<title>A</title><meta property="og:image" content="https://cdn.example/a.png">') });
    const first = await linkCard(db as never, "org1", "https://docs.example/a", { deps, now: 1 });
    expect(first.card).toEqual({ url: "https://docs.example/a", domain: "docs.example", title: "A", unfurled: true });
    await linkCard(db as never, "org1", "https://docs.example/a", { deps, now: 1 + 10 * CARD_TTL_MS });
    expect(fetched).toEqual(["https://docs.example/a"]);
  });

  it("a share keeps the page's picture as a chat image: the card names its id, never the third-party URL", async () => {
    const db = fakeDb();
    const kept: Uint8Array[] = [];
    const { deps, fetched } = web({
      "https://docs.example/a": () => html('<title>A</title><meta property="og:image" content="https://cdn.example/a.png">'),
      "https://cdn.example/a.png": () => png(),
    });
    const keep = async (b: Uint8Array) => (kept.push(b), "a".repeat(32));
    const { card } = await linkCard(db as never, "org1", "https://docs.example/a", { keep, deps, now: 1 });
    expect(card).toEqual({ url: "https://docs.example/a", domain: "docs.example", title: "A", imageId: "a".repeat(32), unfurled: true });
    expect(kept).toEqual([PNG]);
    expect(fetched).toEqual(["https://docs.example/a", "https://cdn.example/a.png"]);
    // A viewer now sees the kept picture; a second share while fresh fetches nothing.
    expect((await linkCard(db as never, "org1", "https://docs.example/a", { deps, now: 2 })).card.imageId).toBe("a".repeat(32));
    await linkCard(db as never, "org1", "https://docs.example/a", { keep, deps, now: 3 });
    expect(fetched).toHaveLength(2);
  });

  it("a share fetches the picture of a card a viewer read first", async () => {
    const db = fakeDb();
    const { deps } = web({ "https://docs.example/a": () => html('<title>A</title><meta property="og:image" content="https://cdn.example/a.png">'), "https://cdn.example/a.png": () => png() });
    await linkCard(db as never, "org1", "https://docs.example/a", { deps, now: 1 });
    expect((await linkCard(db as never, "org1", "https://docs.example/a", { ...SHARE, deps, now: 2 })).card.imageId).toBe("f".repeat(32));
  });

  it("guards the picture like the page: a private redirect, SVG, an oversized file and http are refused, and the card stands without it", async () => {
    const page = (src: string) => () => html(`<title>A</title><meta property="og:image" content="${src}">`);
    const cases: Record<string, Response | (() => Response)>[] = [
      { "https://a.example/": page("https://cdn.example/x.png"), "https://cdn.example/x.png": redirect("http://169.254.169.254/latest/") },
      { "https://a.example/": page("https://cdn.example/x.svg"), "https://cdn.example/x.svg": () => png("image/svg+xml", "<svg/>") },
      { "https://a.example/": page("https://cdn.example/x.png"), "https://cdn.example/x.png": () => png("image/png", new Uint8Array(MAX_IMAGE_BYTES + 1)) },
      {
        "https://a.example/": page("https://cdn.example/x.png"),
        "https://cdn.example/x.png": () => new Response(new Uint8Array(MAX_IMAGE_BYTES + 1), { headers: { "content-type": "image/png", "content-length": String(MAX_IMAGE_BYTES + 1) } }),
      },
      { "https://a.example/": page("http://cdn.example/x.png") },
    ];
    for (const pages of cases) {
      const kept: unknown[] = [];
      const { card } = await linkCard(fakeDb() as never, "org1", "https://a.example/", { keep: async (b) => (kept.push(b), "a".repeat(32)), deps: web(pages).deps, now: 1 });
      expect(card).toEqual({ url: "https://a.example/", domain: "a.example", title: "A", unfurled: true });
      expect(kept).toEqual([]);
    }
  });

  it("refuses a URL that is not a web link", async () => {
    await expect(linkCard(fakeDb() as never, "org1", "javascript:alert(1)", { deps: web({}).deps })).rejects.toThrow(LinkError);
    await expect(linkCard(fakeDb() as never, "org1", "", { deps: web({}).deps })).rejects.toThrow(LinkError);
  });
});

/** An ICO file holding these images (each a width and its bytes), as favicon.ico is laid out. */
function ico(...entries: [width: number, bytes: Uint8Array][]): Uint8Array {
  const out = new Uint8Array(6 + entries.length * 16 + entries.reduce((n, [, b]) => n + b.length, 0));
  const v = new DataView(out.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, entries.length, true);
  let at = 6 + entries.length * 16;
  entries.forEach(([width, bytes], i) => {
    out[6 + i * 16] = width === 256 ? 0 : width;
    v.setUint32(6 + i * 16 + 8, bytes.length, true);
    v.setUint32(6 + i * 16 + 12, at, true);
    out.set(bytes, at);
    at += bytes.length;
  });
  return out;
}
const BMP = new Uint8Array([40, 0, 0, 0, 16, 0, 0, 0, 32, 0, 0, 0]);
const BIG_PNG = new Uint8Array([...PNG, 1, 2, 3]);

describe("link cards: the site's icon", () => {
  const keptIcons = () => {
    const kept: [string, Uint8Array][] = [];
    return { kept, keepIcon: async (src: string, bytes: Uint8Array) => (kept.push([src, bytes]), "c".repeat(32)) };
  };

  it("reads the icon a page declares: a PNG icon before the touch icon, never SVG", () => {
    const base = new URL("https://docs.example/guide/");
    const icon = (head: string) => parseMeta(`<head><title>T</title>${head}</head>`, base).iconSrc;
    expect(icon('<link rel="icon" type="image/svg+xml" href="/i.svg"><link rel="apple-touch-icon" href="/touch.png"><link rel="shortcut icon" href="/f.ico"><link rel="icon" href="i-32.png">')).toBe(
      "https://docs.example/guide/i-32.png",
    );
    expect(icon('<link rel="shortcut icon" href="/f.ico"><link rel="apple-touch-icon" href="/touch.png">')).toBe("https://docs.example/touch.png");
    expect(icon('<link rel="icon" href="/i.svg"><link rel="stylesheet" href="/a.png">')).toBeUndefined();
    expect(icon('<link rel="icon" href="http://docs.example/i.png"><link rel="icon" href="https://10.0.0.1/i.png">')).toBeUndefined();
  });

  it("takes the largest PNG out of an ICO file, and nothing from one that holds only bitmaps", () => {
    expect(pngFromIco(ico([16, BMP], [32, PNG], [256, BIG_PNG]))).toEqual(BIG_PNG);
    expect(pngFromIco(ico([16, BMP]))).toBeUndefined();
    expect(pngFromIco(PNG)).toBeUndefined();
    expect(pngFromIco(new Uint8Array([0, 0, 1, 0, 9, 0]))).toBeUndefined();
  });

  it("a viewer's first read keeps the icon, once: the card names its id and the site is not asked again", async () => {
    const db = fakeDb();
    const { kept, keepIcon } = keptIcons();
    const { deps, fetched } = web({
      "https://docs.example/": () => html('<title>Docs</title><link rel="icon" href="/icon.png"><meta property="og:image" content="https://cdn.example/a.png">'),
      "https://docs.example/icon.png": () => png(),
    });
    const { card } = await linkCard(db as never, "org1", "https://docs.example/", { keepIcon, deps, now: 1 });
    expect(card).toEqual({ url: "https://docs.example/", domain: "docs.example", title: "Docs", iconId: "c".repeat(32), unfurled: true });
    expect(kept).toEqual([["https://docs.example/icon.png", PNG]]);
    expect((await linkCard(db as never, "org1", "https://docs.example/", { keepIcon, deps, now: 2 })).card.iconId).toBe("c".repeat(32));
    // The viewer fetched the page and its icon, never the picture.
    expect(fetched).toEqual(["https://docs.example/", "https://docs.example/icon.png"]);
  });

  it("falls back to /favicon.ico (its PNG), for a page that names no icon and for one that cannot be read", async () => {
    for (const page of [() => html("<title>Docs</title>"), () => new Response("gone", { status: 404 })]) {
      const { kept, keepIcon } = keptIcons();
      const { deps } = web({ "https://docs.example/": page, "https://docs.example/favicon.ico": () => png("image/x-icon", ico([16, BMP], [32, PNG])) });
      expect((await linkCard(fakeDb() as never, "org1", "https://docs.example/", { keepIcon, deps, now: 1 })).card.iconId).toBe("c".repeat(32));
      expect(kept).toEqual([["https://docs.example/favicon.ico", PNG]]);
    }
  });

  it("asks a site with no usable icon once, and guards the icon like the picture", async () => {
    const page = () => html('<title>A</title><link rel="icon" href="https://cdn.example/i.png">');
    const cases: Record<string, Response | (() => Response)>[] = [
      { "https://a.example/": page },
      { "https://a.example/": page, "https://cdn.example/i.png": redirect("http://169.254.169.254/latest/") },
      { "https://a.example/": page, "https://cdn.example/i.png": () => png("image/svg+xml", "<svg/>") },
      { "https://a.example/": page, "https://cdn.example/i.png": () => png("image/png", new Uint8Array(MAX_ICON_BYTES + 1)) },
      { "https://a.example/": page, "https://cdn.example/i.png": () => png("image/x-icon", ico([16, BMP])) },
    ];
    for (const pages of cases) {
      const db = fakeDb();
      const { kept, keepIcon } = keptIcons();
      const { deps, fetched } = web(pages);
      const first = await linkCard(db as never, "org1", "https://a.example/", { keepIcon, deps, now: 1 });
      expect(first.card).toEqual({ url: "https://a.example/", domain: "a.example", title: "A", unfurled: true });
      expect(kept).toEqual([]);
      const asked = fetched.length;
      await linkCard(db as never, "org1", "https://a.example/", { keepIcon, deps, now: 2 });
      expect(fetched).toHaveLength(asked);
    }
  });

  it("gives a card kept before icons existed its icon on the next view, without reading the page again or changing its age", async () => {
    const db = fakeDb();
    const { deps, fetched } = web({ "https://docs.example/a": () => html("<title>A</title>"), "https://docs.example/favicon.ico": () => png() });
    await linkCard(db as never, "org1", "https://docs.example/a", { deps, now: 5 });
    const { keepIcon } = keptIcons();
    expect((await linkCard(db as never, "org1", "https://docs.example/a", { keepIcon, deps, now: 9 })).card.iconId).toBe("c".repeat(32));
    expect(fetched).toEqual(["https://docs.example/a", "https://docs.example/favicon.ico"]);
    expect(db.rows.get("org1|https://docs.example/a")!.fetched_at).toBe(5);
  });

  it("a share that reads the page again keeps the icon it has", async () => {
    const db = fakeDb();
    const { keepIcon } = keptIcons();
    const { deps, fetched } = web({ "https://docs.example/a": () => html('<title>A</title><link rel="icon" href="/icon.png">'), "https://docs.example/icon.png": () => png() });
    await linkCard(db as never, "org1", "https://docs.example/a", { ...SHARE, keepIcon, deps, now: 1 });
    const again = await linkCard(db as never, "org1", "https://docs.example/a", { ...SHARE, keepIcon, deps, now: 1 + CARD_TTL_MS });
    expect(again.card.iconId).toBe("c".repeat(32));
    expect(fetched).toEqual(["https://docs.example/a", "https://docs.example/icon.png", "https://docs.example/a"]);
  });
});
