---
"@dorks/desktop": patch
---

Move MCP OAuth consent screen onto dorks.build

External MCP connections now authorize on dorks.build/oauth/consent using Dorks' own buttons, workspace selector, and icons instead of a raw HTML page served from the API worker.
