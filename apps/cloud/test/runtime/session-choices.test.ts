import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { ChoiceError, claudeChoice, cleanAgentCommands, cleanAgentModels } from "../../src/runtime/sessionChoices.ts";

const offered = cleanAgentModels([
  { model: "default", name: "Default", efforts: ["low", "high"] },
  { model: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "max", "bogus"], fast: true },
  { model: "bad model!", name: "x", efforts: [] },
]);

test("the agent's model list keeps well-formed entries and known efforts", () => {
  assert.deepEqual(
    offered.map((m) => [m.model, m.efforts]),
    [
      ["default", ["low", "high"]],
      ["opus", ["low", "medium", "high", "max"]],
    ],
  );
  assert.deepEqual(cleanAgentCommands([{ name: "review", description: "Review" }, { name: "has space" }, "x"]), [{ name: "review", description: "Review" }]);
});

test("a Claude choice is one the agent offers, with an effort and fast mode it supports; nothing named is the default", () => {
  assert.deepEqual(claudeChoice(offered, null, null, false), { fast: false });
  assert.deepEqual(claudeChoice(offered, "opus", "max", true), { model: "opus", effort: "max", fast: true });
  assert.deepEqual(claudeChoice(offered, "", "high"), { model: undefined, effort: "high", fast: false });
  assert.throws(() => claudeChoice(offered, "sonnet", null), ChoiceError);
  assert.throws(() => claudeChoice(offered, "", "max"), ChoiceError, "the default model has no max");
  assert.throws(() => claudeChoice(offered, "default", null, true), ChoiceError, "no fast mode");
  assert.throws(() => claudeChoice(offered, 3, null), ChoiceError);
  // Before the agent has reported its models: any well-formed pair.
  assert.deepEqual(claudeChoice([], "claude-opus-5-5", "xhigh"), { model: "claude-opus-5-5", effort: "xhigh", fast: false });
  assert.throws(() => claudeChoice([], "opus", "extreme"), ChoiceError);
});
