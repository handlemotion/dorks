---
"@dorks/desktop": patch
---

A dork on Claude Code answers as its own name again, not "I'm Claude, actually": the bridge sends its standing guidance as one system prompt addition, because Claude Code keeps only the last one when given several. A connection a dork adds keeps a token in its URL sealed, and its secret references are filled in before they are saved.
