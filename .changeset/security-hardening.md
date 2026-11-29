---
"@dorks/desktop": patch
---

Security hardening: the app hands its server token only to its own page, previews can no longer replace the app window, the local server refuses requests addressed to any other host name, and sandboxes are held to limits on concurrent requests and image sizes.
