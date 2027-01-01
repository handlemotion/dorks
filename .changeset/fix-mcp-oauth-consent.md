---
"@dorks/desktop": patch
---

Fix MCP OAuth consent redirect and layout

Clicking Allow on the OAuth consent page could be blocked by the browser's Content Security Policy when redirecting back to an external app like Eevee. The page now allows cross-origin OAuth callback redirects and uses a cleaner, settings-style workspace and scope layout.
