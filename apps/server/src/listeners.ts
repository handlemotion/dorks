import { Context, Effect, Layer } from "effect";
import { startBridgeLinks } from "./http/bridgeLinks";
import { AppEnv } from "./http/route";
import { uiApp } from "./http/ui";
import { cloudAccount } from "./services/cloudAccount";
import { startPhoneLink } from "./services/phoneLink";
import { startMacBoxes, stopMacBoxes } from "./services/macBoxes";

/** How often the Mac app checks that this computer is still linked to the signed-in account. */
const COMPUTER_LINK_MS = 5 * 60_000;

// The UI API's loopback listener under Bun.serve, and the bridge links the server dials out. Each is a scoped resource: closing
// the scope stops it, closing its open connections.

type Server = { readonly port: number | undefined; stop(closeActiveConnections?: boolean): Promise<void> };

const STOP_WAIT_MS = 1_000;

const listen = <S extends Server>(start: () => S) => Effect.acquireRelease(Effect.sync(start), (server) => Effect.promise(() => server.stop(true)).pipe(Effect.timeoutOption(STOP_WAIT_MS)));

export class UiListener extends Context.Service<UiListener, { readonly url: string }>()("dorks/server/UiListener") {
  static readonly layer = Layer.effect(
    UiListener,
    Effect.gen(function* () {
      const app = yield* AppEnv;
      const ui = yield* listen(() => Bun.serve({ hostname: "127.0.0.1", port: app.cfg.uiPort, fetch: uiApp(app).fetch, idleTimeout: 255 }));
      return { url: `http://127.0.0.1:${ui.port}` };
    }),
  );
}

/** The bridge links (http/bridgeLinks.ts): the server dials every awake box's bridge. Nothing listens for sandboxes. */
export class BridgeLinks extends Context.Service<BridgeLinks, { readonly stop: () => void }>()("dorks/server/BridgeLinks") {
  static readonly layer = Layer.effect(
    BridgeLinks,
    Effect.gen(function* () {
      const app = yield* AppEnv;
      if (app.cfg.desktopCompanion) return { stop: () => {} };
      return yield* Effect.acquireRelease(
        Effect.sync(() => startBridgeLinks(app)),
        (links) => Effect.sync(() => links.stop()),
      );
    }),
  );
}

/**
 * The relay link (services/phoneLink.ts): the server dials the cloud relay. In the Mac app it carries cloud sessions' requests to use
 * this computer (docs/local-access.md); a development server also serves its UI API through it.
 */
export class PhoneLinkService extends Context.Service<PhoneLinkService, { readonly stop: () => void }>()("dorks/server/PhoneLink") {
  static readonly layer = Layer.effect(
    PhoneLinkService,
    Effect.gen(function* () {
      const app = yield* AppEnv;
      const ui = uiApp(app);
      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          const link = startPhoneLink(app, (r) => ui.fetch(r));
          if (!app.cfg.desktopCompanion) return link;
          // The Mac app: link this computer to the signed-in account, so cloud sessions can use it (docs/local-access.md).
          const check = () => void cloudAccount.linkComputer(app).catch((e: unknown) => console.error("computer link:", e instanceof Error ? e.message : e));
          check();
          const timer = setInterval(check, COMPUTER_LINK_MS);
          // The local sessions this Mac runs (services/macBoxes.ts) come back with the app.
          startMacBoxes(app);
          return {
            stop: () => {
              clearInterval(timer);
              link.stop();
              void stopMacBoxes(app);
            },
          };
        }),
        (link) => Effect.sync(() => link.stop()),
      );
    }),
  );
}
