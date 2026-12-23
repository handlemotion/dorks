import type { ReactNode } from "react";
import { REPO_URL } from "@dorks/release";
import { cn } from "@dorks/ui/cn";
import { DorksLogo } from "@dorks/ui/dork-face";
import { AppleIcon, GithubIcon } from "#/components/icons";
import { Button } from "#/components/ui/button";
import { getLenis } from "#/lib/lenis";
import type { MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, downloadTitle } from "./Download";

// The site's top bar: the mark, Why / Pricing / Docs in the middle, GitHub, Download and Log In on the right, over a stack of
// progressive blurs. `light` switches it to dark ink for when it sits over a light surface.

/** Hosted account sign-in on this site (src/components/SignIn.tsx). */
export const LOGIN_URL = "/login";

const navItems = [
  { label: "Why", href: "#why" },
  { label: "Pricing", href: "#pricing" },
  { label: "Docs", href: "/docs" },
];

const blurLayers = [
  {
    blur: "backdrop-blur-[2px]",
    mask: "linear-gradient(to bottom, black 0%, black 58%, transparent 100%)",
  },
  {
    blur: "backdrop-blur-[6px]",
    mask: "linear-gradient(to bottom, black 0%, black 44%, transparent 82%)",
  },
  {
    blur: "backdrop-blur-[12px]",
    mask: "linear-gradient(to bottom, black 0%, black 30%, transparent 64%)",
  },
  {
    blur: "backdrop-blur-[20px]",
    mask: "linear-gradient(to bottom, black 0%, black 16%, transparent 46%)",
  },
];

function handleScrollToTop(event: React.MouseEvent<HTMLAnchorElement>) {
  if (window.location.pathname !== "/") return;
  event.preventDefault();
  const lenis = getLenis();
  if (lenis) {
    lenis.scrollTo(0);
  } else {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

/** `middle`: a control for the page under the bar (the landing page's section navigator); it sits between Pricing and Docs in place of Why. */
export function SiteHeader({ release, light: onLightSurface, middle }: { release: MacRelease | null; light: boolean; middle?: ReactNode }) {
  const items = middle ? navItems.filter((item) => item.label !== "Why") : navItems;
  return (
    <header className="fixed inset-x-0 top-0 z-40 flex h-16 w-full items-center justify-between bg-transparent px-4 sm:px-6">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-32">
        {blurLayers.map((layer) => (
          <div
            key={layer.blur}
            className={cn("absolute inset-0", layer.blur)}
            style={{
              maskImage: layer.mask,
              WebkitMaskImage: layer.mask,
            }}
          />
        ))}
      </div>

      <a
        href="/"
        onClick={handleScrollToTop}
        draggable={false}
        aria-label="Scroll to top"
        className={cn(
          "relative z-10 inline-flex size-8 cursor-pointer items-center justify-center rounded-full transition-colors duration-250 ease-out focus-visible:outline-none focus-visible:ring-2",
          onLightSurface ? "text-neutral-950 focus-visible:ring-black/30" : "text-white focus-visible:ring-white/75",
        )}
      >
        <DorksLogo size={26} label="" className="pointer-events-none" />
      </a>

      {middle ? (
        // The middle control sits on the screen's centre line; Pricing and Docs hang off either side of it, whatever their widths.
        <nav aria-label="Primary" className="pointer-events-none absolute inset-x-0 top-0 z-10 hidden h-16 grid-cols-[1fr_auto_1fr] items-center gap-2.5 sm:grid">
          <span className="flex justify-end">
            {items[0] ? (
              <Button className="pointer-events-auto" variant={onLightSurface ? "navLight" : "nav"} size="sm" nativeButton={false} render={<a href={items[0].href} />}>
                {items[0].label}
              </Button>
            ) : null}
          </span>
          <span className="pointer-events-auto">{middle}</span>
          <span className="flex justify-start">
            {items[1] ? (
              <Button className="pointer-events-auto" variant={onLightSurface ? "navLight" : "nav"} size="sm" nativeButton={false} render={<a href={items[1].href} />}>
                {items[1].label}
              </Button>
            ) : null}
          </span>
        </nav>
      ) : (
        <nav aria-label="Primary" className="relative z-10 hidden items-center gap-2.5 sm:absolute sm:left-1/2 sm:flex sm:-translate-x-1/2">
          {items.map((item) => (
            <Button key={item.label} variant={onLightSurface ? "navLight" : "nav"} size="sm" nativeButton={false} render={<a href={item.href} />}>
              {item.label}
            </Button>
          ))}
        </nav>
      )}

      <div className="relative z-10 flex items-center gap-2.5">
        <Button variant={onLightSurface ? "navLight" : "nav"} size="icon-sm" aria-label="GitHub" nativeButton={false} render={<a href={REPO_URL} target="_blank" rel="noreferrer" />}>
          <GithubIcon />
        </Button>
        <Button
          variant={onLightSurface ? "navFillLight" : "navFill"}
          size="compact"
          className="sm:max-md:hidden"
          nativeButton={false}
          title={downloadTitle(release)}
          render={<a href={DOWNLOAD_URL} />}
        >
          <AppleIcon className="-mt-0.5" />
          <span>Download</span>
          {release ? <span className="hidden tabular-nums opacity-70 xl:inline">v{release.version}</span> : null}
        </Button>
        <Button variant={onLightSurface ? "solidDark" : "solid"} size="sm" nativeButton={false} render={<a href={LOGIN_URL} />}>
          Log In
        </Button>
      </div>
    </header>
  );
}
