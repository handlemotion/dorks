// @ts-check
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";

/** astro dev's half of src/worker.ts's /invite/<id> rewrite: every invitation id gets the one /invite page. */
function invitePages() {
  return {
    name: "dorks-invite-pages",
    /** @param {import("vite").ViteDevServer} server */
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/invite\/[^/?]+\/?(\?|$)/.test(req.url)) req.url = "/invite/";
        next();
      });
    },
  };
}

/** Pages for astro dev only, never built: /dev/og, the link preview card that scripts/og-image.mjs screenshots. */
function devPages() {
  return {
    name: "dorks-dev-pages",
    hooks: {
      /** @param {{ command: string; injectRoute: (route: { pattern: string; entrypoint: string }) => void }} options */
      "astro:config:setup": ({ command, injectRoute }) => {
        if (command === "dev") injectRoute({ pattern: "/dev/og", entrypoint: fileURLToPath(new URL("./src/dev/og.astro", import.meta.url)) });
      },
    },
  };
}

// Static output only: the edge Worker (src/worker.ts) serves dist/ as assets.
export default defineConfig({
  site: "https://dorks.build",
  devToolbar: { enabled: false },
  integrations: [react(), devPages()],
  vite: {
    plugins: [tailwindcss(), invitePages()],
  },
});
