---
"@dorks/web": patch
---

Peeking sidebar stays opaque and matches the page color

Hovering the toggle when the sidebar is collapsed now slides the sidebar in solid from the left edge instead of fading it in over the page. It uses the page background color (white in light mode, raised dark in dark mode) while peeking, and the pinned sidebar stays grey.
