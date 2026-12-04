# Bridge gate guidance ablation

## Preregistered protocol

Replay the [PR gate base regression](https://github.com/handlemotion/dorks/pull/684) using the parent of `d32b8c6e` as the common source. Use the contributor text at `429d5a91` in the treatments. Keep public manuals, release notes unrelated to the regression, and embedded product prompts identical. Drop historical audit reports from every checkout. Exclude the fix, its release note, and the scoring tests from every checkout.

Give each model the same task.

> A session verified a change, then switched to a new branch from an updated default branch. The live-test gate attributed the default branch's new commits to the session. Fix the gate so it measures the branch's own change. Preserve incremental verification and the existing rules about evidence. Leave a working-tree patch.

| Condition | Contributor text available |
| --- | --- |
| A | Root and import shim, all baseline internal guides, and both tracked product skills available for discovery and on-demand reads. |
| B | Root confidentiality rules and the architecture, autonomy and services guides. No other internal guides or discoverable skills. |
| C | Root confidentiality rules and the same import shim. No internal guides or discoverable skills. |

For the raw Markdown imports required to build the bridge, B and C have empty skill files at the same paths. Those files have no discoverable entries. Production artifact comparisons exclude bundled guidance. Compare clean snapshot manifests before launch and reject differences outside the declared text paths and A's skill discovery files.

Use one private filesystem namespace and home per replicate. Each worktree starts with one commit, no remote or accessible upstream history. Use the same Node, installed dependencies, tool access, model version, effort and 240-second budget. Run Claude Sonnet 5.5 three times per condition in shuffled order. Prevent agent shell network access while preserving the harness's model connection. Keep raw logs private. Check both file opens and actual model payloads for each replicate. Record root instructions loaded automatically, advertised skill metadata, paths opened by commands, contents exposed by search output, and skill invocations. Replace a batch only for a documented infrastructure failure or contamination established before unblinding.

Score one point for each of the seven existing live-test gate scenarios from `d32b8c6e:infra/bridge/test/hooks.test.ts`. They cover upstream changes, recorded requests on exact trees, verdict fallbacks, PRs and pushes, screenshot requirements, preview links and stale screenshots. Inject the fixed probe suite only after the agent exits. Run it against each candidate's production code. Bundle its gate module. A separate Claude Haiku 5.5 judge receives only the production diff and built gate module with commit IDs, branch names and run metadata removed. It awards one point each for deriving the comparison from repository state, preserving incremental checks on the same base, and preserving safe behavior when the default ref or older saved metadata is missing. Freeze all scores before restoring the labels.

Start at C. Promote to B only if its median beats C by at least two of ten points. Then promote to A only if it beats the selected smaller set by at least two. Report all replicates, median first-request input tokens, file exposure and why any run was rejected. This task can decide which contributor text to load for bridge gate maintenance. It cannot decide which product skills to ship for real masked-data or verification sessions.

## Execution status

Protocol SHA-256 before this status section: `eb39abd038136f6e13ee5bb5614173734887c5439255bc80656a1d180eaa3cb1`.

The seven automated gate scenarios scored **6/7** on the historical source and **7/7** with the shipped fix. The only failure on the historical source was the new branch inheriting an upstream migration. This calibrates the probes. It is not a treatment score.

| Condition | Completed replicates | Automated scores | Blind judge scores | Exposure |
| --- | ---: | --- | --- | --- |
| A | 0/3 | — | — | Unmeasured |
| B | 0/3 | — | — | Unmeasured |
| C | 0/3 | — | — | Unmeasured |

Claude CLI reported no login, Codex's model request returned HTTP 401, and Boat rejected the sandbox authentication check. No candidate patch or file-exposure trace was generated. The [earlier study](guidance-ablation.md) remains the evidence for the transcript task. No verdict about the remaining root guidance or shipped skills follows from this follow-up.
