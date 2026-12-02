---
"@dorks/desktop": patch
---

Keep cloud transcripts streaming under heavy output by making the bridge write queued batches in order. Use the same event decoding for live transcripts and older pages.
