# theseus, vendored

These files are a copy of the library half of [theseus](https://github.com/handlemotion/theseus) (`src/`, commit `f9aa55d`, MIT): the sizes, the policy, the resize plan, the memory signals and the decision engine, the boat client and the controller that resizes a sandbox by stop and resume. Its CLI, its HTTP handler and its in-box agent are not here; the bridge runs the sampler and the decision engine itself (`infra/bridge/src/resize`).

Why a copy: theseus is a private repository and `@dorks/core` is published to npm from a public one, so neither a git dependency nor a private package can be installed by CI or by anyone who installs `@dorks/core`. Once theseus is published, replace this folder with the dependency.

Do not edit these files here. Fix theseus, then copy the files again and run `vp fmt`. The only changes made here are the first line of each file and the formatting.

MIT License, Copyright (c) 2026 handlemotion. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: the above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
