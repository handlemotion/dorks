---
"@dorks/cloud": patch
"@dorks/web": patch
"@dorks/shared": patch
---

Merging from the pull request panel or a Merge card no longer stops on pushes that only brought the base branch in, such as Update branch or the agent merging main. Dorks still refuses commits that change the pull request itself. A branch that falls behind a base requiring up-to-date branches no longer needs Update branch: Merge brings the base in and turns on GitHub's auto-merge, and the panel shows "Merges when checks pass".
