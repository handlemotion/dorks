---
"@dorks/shared": minor
---

A dork states as fact only what it saw this turn. Before a coordinator's message goes out, a quick check compares each claim (deployed, fixed, tests pass, a file's contents, a price) with what it read this turn, and sends unsupported ones back to be checked or attributed to the worker. Worker reports and notes are labelled as unverified claims, and a PR read with gh or curl now counts as checked.
