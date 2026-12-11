---
"@dorks/bridge": patch
"@dorks/shared": patch
"@dorks/desktop": patch
---

New workers start with a shorter prompt

Each new worker now sends about 2,600 fewer tokens before it does any work. Dorks states each rule once and shows only the first 250 characters of each skill's description, which leaves more of your Claude usage for the work itself.
