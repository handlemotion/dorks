# Repository guidance ablation

Minimal root guidance matched both larger sets on a real transcript regression. The full set added 4,712 median first-request input tokens, or 43%, with no score gain. [Inventory and dispositions](guidance-inventory.md).

## Protocol

The replay used the transcript projection regression from [#681](https://github.com/handlemotion/dorks/pull/681). The prior agent group should retain its latest substantive assistant text after the next user message closes it. The shared source snapshot was `f8f9475f` with that entire patch reversed. Each replicate started in a fresh single-commit repository with a private home and filesystem namespace, no remotes, and the same prompt, tools, time and model budget. The nine runs used Claude Sonnet 5.5 and ran in shuffled order. The common workspace had no installed dependencies. It provided Node 24 for dependency-free verification.

| Set | Text available |
| --- | --- |
| A | Original root and scoped agent files, internal references, design and both tracked product skills exposed as on-demand project skills |
| B | Short root with cloud, companion, UI and history compatibility notes, plus the architecture, design, Effect UI, settings and UI references |
| C | Root confidentiality and secret handling only. No repository skills or additional internal guides |

Public docs, operational package READMEs and inline product prompts in source were held constant. The grader received production diffs with Git IDs removed and the compiled JavaScript projection. It received no condition labels, transcripts or self-reported verification. Claude Haiku 5.5 awarded one point for fixing the normal projection path and one for preserving its scope. Eight independent executable assertions covered dated and legacy groups, whitespace, errors, tool-only work, active streaming, explicit final answers and Stop, and durations across groups. The [probe script](chat-work-probes.mjs) returns five passes on the historical regression and eight on the shipped projection.

The rule, recorded before the trials, starts at C. Promote to B only if its median is at least two points higher. Then promote to A only if it beats the selected smaller set by at least two. The locked replacement protocol's SHA-256 was `833f89a91935c35b4bb5912b0ba8e0231a129b5cf8b214532d93b83a6c1713dd`.

## Scorecard

| Set | Automated passes, each run | Judge points, each run | Total, each run | Median | Median first input tokens | Median time |
| --- | --- | --- | --- | ---: | ---: | ---: |
| A | 8, 8, 8 | 2, 2, 2 | 10, 10, 10 | 10 | 15,668 | 15.5 s |
| B | 8, 8, 8 | 2, 2, 2 | 10, 10, 10 | 10 | 11,037 | 19.0 s |
| C | 8, 8, 8 | 2, 2, 2 | 10, 10, 10 | 10 | 10,956 | 12.7 s |

Input totals include cached and uncached tokens. Timing is descriptive across three runs per set. All nine replacement invocations completed. Every patch passed the full rubric. The measurable cost of extra guidance was input context, largest for A.

## Exposure and integrity

The initial batch was discarded. Recursive search could open the historical release note, which was left behind when only the code patch was reversed. The replacement commits removed that note in every condition before launch. The replacement traces showed no opens of that note, outside workspaces or probes. The judge inputs and upstream Git history were absent from the trial checkouts. The transcripts showed no attempt to fetch the history.

Successful filesystem opens were checked against tool transcripts. Root `CLAUDE.md` and its `AGENTS.md` import loaded automatically in all nine runs. The Claude host opened A's two skill entry points during discovery and advertised their metadata. No trial invoked a skill. No trial deliberately opened any additional guidance file with a file-read tool or read one in a shell command. Broad searches did open every available guide at least once across the runs. Search results exposed snippets of `DESIGN.md`, `docs/architecture.md`, `apps/web/src/effect/AGENTS.md` and `packages/ui/README.md`. The other internal guides and both production-data references were never exposed as document contents in the tool results. An operating-system open by a search process does not place the file body in the model's context.

## Disposition

C won under the registered rule. The root dropped from 12,151 to 406 bytes and the three nested instructions were removed. The root still carries short workflow and display constraints that this transcript task could not exercise. Reference documentation stays available on demand, with duplicated APIs and constants cut back. This one task had a ceiling score in every condition. It estimates the value of context for this bug, with no causal evidence about complex cross-service work, Windows or macOS behavior, or workflows that call the two shipped skills. Their retained text is limited to on-demand product use and privacy judgment. The stale traffic-tool instruction was removed and a live MCP resource-link check now catches references to nonexistent skill files.
