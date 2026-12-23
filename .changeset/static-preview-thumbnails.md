---
"@dorks/web": patch
---

Preview thumbnails no longer slow down chats

Preview tiles in Artifacts and preview cards in the thread now draw a lightweight placeholder instead of mounting a live scaled iframe for every preview. Clicking a tile or card still opens the live preview as before.
