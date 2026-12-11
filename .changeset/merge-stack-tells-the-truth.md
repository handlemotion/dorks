---
"@dorks/desktop": patch
"@dorks/shared": patch
---

Merge stack is green only when the whole stack can merge

The merge button in a worker's pull request tab reads every pull request in the stack. When one has a conflict or failing checks, the button turns grey, a line under it names that pull request and the reason, and Resolve conflicts or Fix checks asks the worker to fix it. The merge card in chat follows the same rule, and a worker keeps being told about a conflict on its pull request until it has heard it.
