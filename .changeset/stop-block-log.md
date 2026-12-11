---
"@dorks/bridge": patch
"@dorks/desktop": patch
---

Workers record every time a check sends them back

Each time the end-of-turn checks send a worker back, the box now writes one line with the check's name. That lets us count which checks cost the most usage and make those cheaper first.
