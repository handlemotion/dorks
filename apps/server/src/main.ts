import { Cause, Deferred, Effect, Exit, Layer } from "effect";
import { PhoneLinkService, UiListener } from "./listeners";
import { parentPid, watchParent } from "./parentWatch";
import { appLayer } from "./server";

// The Mac app's companion (Bun): Dorks Cloud sign-in, this computer's link to the relay, local access for cloud sessions and the
// boxes of local sessions (docs/architecture.md). The app is a stack of Layers: config, then the database and hub, the app, the UI
// listener and the relay link. Shutdown (SIGTERM, SIGINT, or the supervisor going away) closes the stack in reverse: stop the relay
// link and the local sessions' bridges, stop the listener, close the database.

const main = Layer.mergeAll(UiListener.layer, PhoneLinkService.layer).pipe(Layer.provideMerge(appLayer));

const stopRequested = Deferred.makeUnsafe<void>();
const requestStop = () => void Deferred.doneUnsafe(stopRequested, Effect.void); // a second signal is a no-op

const program = Effect.gen(function* () {
  const ui = yield* UiListener;
  yield* PhoneLinkService;
  // One JSON line for the supervisor (the desktop shell waits for it).
  console.log(JSON.stringify({ ready: true, ui: ui.url }));
  yield* Deferred.await(stopRequested);
}).pipe(Effect.provide(main));

const parent = parentPid(process.env);
if (parent) {
  watchParent(parent, () => {
    console.error("supervisor is gone; shutting down");
    requestStop();
  });
}
process.on("SIGTERM", requestStop);
process.on("SIGINT", requestStop);

void Effect.runPromiseExit(program).then((exit) => {
  if (Exit.isFailure(exit)) console.error("server failed", Cause.pretty(exit.cause));
  process.exit(Exit.isSuccess(exit) ? 0 : 1);
});
