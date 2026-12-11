// Renders dorks.build's link preview (public/og.png, 1200×630) from the dev-only /dev/og page (src/dev/OgCard.tsx) with headless
// Chrome. Run astro dev first (pnpm --filter @dorks/site dev), then: node apps/site/scripts/og-image.mjs [http://localhost:4321]
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const base = process.argv[2] ?? "http://localhost:4321";
const out = fileURLToPath(new URL("../public/og.png", import.meta.url));
const chrome = process.env.CHROME ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

execFileSync(
  chrome,
  [
    "--headless=new",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=1200,630",
    // Time for the fonts and the background photo to load before the shot.
    "--virtual-time-budget=5000",
    `--screenshot=${out}`,
    `${base}/dev/og`,
  ],
  { stdio: "inherit" },
);
console.log(`wrote ${out}`);
