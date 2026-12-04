import { createNormalizer } from "@dorks/core/normalize";
import { errorEvent, type ClientEventBody, type FromBridge } from "@dorks/shared";

// Cloud sessions (S2Transport): the bridge turns the agent's stream into the client events the transcript holds, as the server does
// for a Mac (apps/server/src/services/bridge.ts, applyEvent): the same normalizer (@dorks/core), the turn's final message named on
// its turn_complete, a turn the user stopped marked `stopped`. What the server would have written to the dork row instead (the
// session id, turn boundaries, the preview) comes out as state frames for the Worker.

/** What the Worker hears about on `POST /v1/bridge/:id/state`: the bridge's control frames plus these, derived from the stream. */
export type StateFrame =
  | Exclude<FromBridge, { t: "event" }>
  | { t: "session"; sessionId: string; model?: string }
  | { t: "turn_started" }
  | { t: "turn_idle" }
  /** The last assistant message's start, for the session list. */
  | { t: "preview"; text: string };

/** A finished turn's final answer, as the agent wrote it. */
export type FinalAnswer = { messageId: string; text: string };

/**
 * Claude's `terminal_reason` on the result of a turn its abort signal ended: a Stop, a pause's flush, or the user's own message sent
 * mid-turn with priority "now" (claude.ts, STEER_NOW), which cuts short an answer still being written and runs next. The result is
 * an `error_during_execution`, but nothing failed: the turn made way.
 */
const ABORTED = new Set(["aborted_streaming", "aborted_tools"]);
const abortedResult = (raw: unknown) => {
  const r = raw as { type?: unknown; terminal_reason?: unknown } | null;
  return r?.type === "result" && typeof r.terminal_reason === "string" && ABORTED.has(r.terminal_reason);
};

export class SessionNormalizer {
  private normalize = createNormalizer();
  private finalMsgId = "";
  private finalText = "";
  /** Set when an interrupt is delivered: the turn it ends is `stopped`, not failed. */
  interruptRequested = false;

  /** One agent line: its client events (in order) and the state frames it implies. */
  line(raw: unknown): { events: ClientEventBody[]; state: StateFrame[]; final?: FinalAnswer } {
    const events: ClientEventBody[] = [];
    const state: StateFrame[] = [];
    let final: FinalAnswer | undefined;
    let stopped = false;
    let madeWay = false;
    for (const n of this.normalize(raw)) {
      if (n.kind === "session") state.push({ t: "session", sessionId: n.sessionId, ...(n.model ? { model: n.model } : {}) });
      else if (n.kind === "idle") state.push({ t: "turn_idle" });
      else if (n.kind === "running") state.push({ t: "turn_started" });
      else {
        let body = n.body;
        if (body.type === "assistant_message") ((this.finalMsgId = body.messageId), (this.finalText = body.text));
        if (body.type === "tool_use") this.finalMsgId = "";
        if (body.type === "turn_complete") {
          stopped = this.interruptRequested && body.outcome === "failed";
          // Aborted without the user's Stop: their next message took its place (or the box paused). It ends with no outcome.
          madeWay = !stopped && body.outcome === "failed" && abortedResult(raw);
          ({ body, final } = this.endTurn(body, stopped, madeWay));
        }
        if ((stopped || madeWay) && body.type === "error" && body.error?.code === "turn_failed") continue;
        events.push(body);
        if (body.type === "assistant_message") state.push({ t: "preview", text: body.text.slice(0, 140) });
      }
    }
    return { events, state, ...(final ? { final } : {}) };
  }

  /**
   * A turn_complete with its outcome and final message stamped, and that final answer; the turn's state starts over. A turn that
   * made way for the next one has no outcome: it neither failed nor was stopped.
   */
  private endTurn(body: Extract<ClientEventBody, { type: "turn_complete" }>, stopped: boolean, madeWay = false): { body: ClientEventBody; final?: FinalAnswer } {
    const outcome = stopped ? "stopped" : madeWay ? undefined : body.outcome;
    const id = outcome === "done" ? this.finalMsgId : "";
    const final = id ? { messageId: id, text: this.finalText } : undefined;
    this.finalMsgId = "";
    this.finalText = "";
    this.interruptRequested = false;
    const { outcome: _, ...rest } = body;
    return { body: { ...rest, ...(outcome ? { outcome } : {}), ...(id ? { finalMessageId: id } : {}) }, ...(final ? { final } : {}) };
  }

  /** The client events the server writes for a control frame (the bridge's stderr tail is already scrubbed of known secrets). */
  static noteFor(frame: Exclude<FromBridge, { t: "event" }>): ClientEventBody[] {
    if (frame.t === "agent_exited") {
      const why = frame.stderrTail.trim().split("\n").pop()?.trim().slice(0, 200);
      return [{ type: "agent_exited", message: `agent exited (code ${frame.code ?? "?"})${why ? `: ${why}` : ""}` }];
    }
    if (frame.t === "codex_issue") return [errorEvent({ code: "failed", message: frame.message })];
    if (frame.t === "condensed") return [{ type: "answer_condensed", messageId: frame.messageId, text: frame.text }];
    return [];
  }
}
