import type { ThreadResponse } from "./threadProtocol";

/**
 * What goes to the thread at once, with what is queued before it, not with the next frame's batch: the end of a response (a chat's
 * first reads wait on each other, so a frame's wait each would add up as it opens), and what starts in step with a native animation.
 */
const AT_ONCE = new Set<ThreadResponse["kind"]>(["end", "error", "keyboard", "images", "session", "send", "scrollToEnd"]);

/**
 * The host's messages to the thread, batched. Each `injectJavaScript` is a round trip into WebKit (a script to compile and run), and a
 * fetch sends several messages (head, body, end) and a stream many chunks a second, so they go together, in order: a response in
 * one script as it ends, a stream's chunks and other updates once per frame. A message that one throws on does not stop the rest.
 */
export function threadBridge(inject: (script: string) => void, schedule: (flush: () => void) => unknown = requestAnimationFrame) {
  let queue: string[] = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    inject(`(()=>{const r=window.receiveDorksPhoneMessage;if(!r)return;for(const m of [${batch.join(",")}])try{r(m)}catch(e){setTimeout(()=>{throw e})}})();true;`);
  };
  return {
    send(message: ThreadResponse) {
      queue.push(JSON.stringify(message));
      if (AT_ONCE.has(message.kind)) return flush();
      if (scheduled) return;
      scheduled = true;
      schedule(flush);
    },
    /** Sends what is queued now, before a script that must follow it. */
    flush,
    /** Drops what is queued (the document is reloading). */
    clear() {
      queue = [];
    },
  };
}
