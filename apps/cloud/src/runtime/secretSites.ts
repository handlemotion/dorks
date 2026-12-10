import { getDomain } from "tldts";

// Where a dork's secure input may be sent (brainTools.ts secret_fetch): a site, the registrable domain (eTLD+1, by the public suffix
// list with its private section) of a host the owner allowed. dashboard.stripe.com allows api.stripe.com (both stripe.com), while a
// shared suffix keeps each tenant apart: foo.github.io, my-app.vercel.app and x.workers.dev are sites of their own. A host that is
// itself a public suffix (postman-echo.com is one), an IP or a single label has no site: only that exact host.

/** The site a host belongs to, or null when it has none (see above). */
export function siteOf(host: string): string | null {
  return getDomain(host.toLowerCase(), { allowPrivateDomains: true });
}

/** What the owner's card names: each host as its site (or itself, when it has none), once. */
export function sitesOf(hosts: readonly string[]): string[] {
  return [...new Set(hosts.map((h) => siteOf(h) ?? h.toLowerCase()))];
}

/** Whether a request to `host` may carry a value allowed for `allowed`: same site, or the exact host when an allowed one has no site. */
export function siteAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  const site = siteOf(h);
  return allowed.some((a) => {
    const s = siteOf(a);
    return s ? site === s : h === a.toLowerCase();
  });
}
