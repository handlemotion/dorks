// Where a dork brain's scripts run (brainTools.ts codemode): pi-codemode's QuickJS VM in a Durable Object of its own, reached with
// `RemoteCodemodeSandbox` from the brain. The brain keeps the host role (the tools, the journal, the deadline, Stop), this object only
// runs the VM, so a script that computes holds this object's thread and not the brain's: the owner's next message and Stop still land.
// One instance per session (`idFromName(sessionId)`), and it keeps nothing between scripts.
//
// It is a class of this Worker, not a Worker of its own as pi-codemode suggests: objects of one Worker are placed apart in practice but
// may share an isolate. Moving it out is a binding change (`script_name` on CODEMODE_SANDBOX) plus a deploy of that Worker first.
import { CodemodeSandboxDurableObject } from "@earendil-works/pi-codemode/cloudflare";

export class CodemodeSandbox extends CodemodeSandboxDurableObject {
  /** A script's compute without a tool call, in interrupt polls: a few seconds of pure work, then it stops as a timeout. */
  protected override maxInterruptBudget = 200_000;
}
