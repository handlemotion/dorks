---
"@dorks/desktop": patch
---

A worker's tokens and cost count up while it works

The line under a worker's title used to stay at "0 tokens · $0.00" until its first turn ended, which can take twenty minutes. It now updates every few seconds while Claude Code, Codex or Antigravity works, and the cost shown mid-turn for Claude is an estimate at list prices until the turn ends. A long first message used as a title is now cut at a whole word with an ellipsis.
