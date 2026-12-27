---
"@dorks/desktop": patch
"@dorks/core": patch
---

Workers no longer fall asleep in the middle of a task

A message to a sleeping worker could start its work while Dorks still counted it as idle, so it went back to sleep about five minutes later with the task unfinished. It now stays awake until its turn ends.
