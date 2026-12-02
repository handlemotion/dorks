import { createInterface } from "node:readline";
const respond = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
const promptIds = [];
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  switch (request.method) {
    case "initialize":
      respond(request.id, { protocolVersion: 1, agentCapabilities: { _meta: { "cognition.ai/midTurnPrompts": true } } });
      break;
    case "session/new":
      respond(request.id, { sessionId: "devin-qa" });
      break;
    case "session/set_config_option":
      respond(request.id, {});
      break;
    case "session/prompt":
      promptIds.push(request.id);
      if (promptIds.length === 3) {
        respond(promptIds[0], { stopReason: "end_turn" });
        respond(promptIds[2], { stopReason: "end_turn" });
        respond(promptIds[1], { stopReason: "end_turn" });
      }
      break;
  }
}
