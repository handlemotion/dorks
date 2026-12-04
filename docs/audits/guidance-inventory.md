# Repository guidance inventory

Baseline `f8f9475f`. Sizes are Git blob bytes before pruning. This covers all tracked Markdown, MDX and text files, plus both agent hook rule files. The repository has no tracked Cursor rules. User-installed skills and provider defaults live outside the repository.

- **R** means a claim restates code, types or configuration. Remove or replace it with a source pointer.
- **E** means a claim can be enforced. Use the existing check where possible. New enforcement in this change covers the Effect UI import boundary, companion environment variable names and links between served skill files.
- **J** means a judgment, intent, public manual or operational decision. Keep it where the relevant reader needs it. A public release record or security policy has value beyond the agent prompt.

| File | Baseline bytes | Claim groups |
| --- | ---: | --- |
| `.changeset/README.md` | 332 | J: release record or release contribution guidance for people. |
| `.changeset/btw-while-working.md` | 173 | J: release record or release contribution guidance for people. |
| `.changeset/build-drift-refresh.md` | 309 | J: release record or release contribution guidance for people. |
| `.changeset/faster-secret-check.md` | 175 | J: release record or release contribution guidance for people. |
| `.changeset/iphone-chat-native-composer.md` | 272 | J: release record or release contribution guidance for people. |
| `.changeset/iphone-home-no-repo-chat.md` | 126 | J: release record or release contribution guidance for people. |
| `.changeset/machine-change-card-diff.md` | 237 | J: release record or release contribution guidance for people. |
| `.changeset/pr-gate-own-diff.md` | 187 | J: release record or release contribution guidance for people. |
| `.changeset/pr-subscribe-answers-fast.md` | 155 | J: release record or release contribution guidance for people. |
| `.changeset/steered-work-keeps-last-message.md` | 191 | J: release record or release contribution guidance for people. |
| `.changeset/stop-ends-background-tasks.md` | 187 | J: release record or release contribution guidance for people. |
| `.changeset/verification-checklist.md` | 226 | J: release record or release contribution guidance for people. |
| `.changeset/wider-chat-details.md` | 137 | J: release record or release contribution guidance for people. |
| `.claude/settings.json` | 368 | E: existing executable landmines hook. No duplicated instruction body. |
| `.codex/hooks.json` | 283 | E: existing executable landmines hook. No duplicated instruction body. |
| `AGENTS.md` | 12,151 | R: workspace layout, commands, cloud and provider mechanics, UI kit defaults, hooks and gate behavior. E: companion env registry, Effect and design boundaries, settings shape, tests and landmine hooks. J: confidentiality, secret ownership, branch/stack and release judgment, live provider parity and headless evidence. |
| `CLAUDE.md` | 11 | E: single import of the canonical root instructions lets both harnesses see the same policy. |
| `CONTRIBUTING.md` | 677 | J: contributor policy, forks and contribution channels. |
| `DESIGN.md` | 22,664 | R: palette, dimensions, typography, component catalog, and state-by-state implementation. E: shadows, weights, shared component variants, settings decisions already enforced by the kit. J: hierarchy, reading order, motion intent, visual evidence. |
| `README.md` | 1,307 | R: package layout and dev entry points. J: product framing and human entry points. |
| `SECURITY.md` | 5,974 | R: implemented access checks and isolation configuration. E: boundaries testable at relay, auth and preview entry points. J: threat model, accepted risks and responsible disclosure. |
| `apps/cloud/README.md` | 5,359 | R: script, route and binding names. E: smoke and deployment steps already executable. J: local credentials/bootstrap, external setup and release decisions. |
| `apps/desktop/CHANGELOG.md` | 153,227 | J: release record or release contribution guidance for people. |
| `apps/docs/AGENTS.md` | 634 | R: Mintlify location, navigation config and checks in the docs README. E: frontmatter and link validation via Mintlify. J: reader and division between product guidance and internals. |
| `apps/docs/README.md` | 536 | R: config locations and deployment trigger. J: human preview and publishing entry point. |
| `apps/docs/automations.mdx` | 787 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/builds.mdx` | 1,044 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/customize.mdx` | 1,170 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/from-source.mdx` | 730 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/index.mdx` | 1,563 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/iphone.mdx` | 302 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/pull-requests.mdx` | 1,700 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/quickstart.mdx` | 1,977 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/security.mdx` | 1,044 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/sessions.mdx` | 1,404 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/docs/verification-data.mdx` | 5,311 | J: published product guidance for people. Any repeated mechanics serve the public interface. |
| `apps/mobile/CHANGELOG.md` | 1,002 | J: release record or release contribution guidance for people. |
| `apps/mobile/README.md` | 6,344 | R: package scripts, runtime variables and update configuration. E: simulator launch and native fingerprint already encoded by the iOS script. J: hardware/setup prerequisites, credential and distribution procedure. |
| `apps/site/AGENTS.md` | 3,848 | R: Astro structure, style tokens, feature islands, auth and routing. E: styles, media queries, deployment configuration and URL policy. J: brand and feature illustration intent. |
| `apps/web/README.md` | 2,145 | R: dev scripts, source layout and connection selection logic. J: local entry point and mock limitations. |
| `apps/web/src/components/settings/README.md` | 7,865 | R: parts signatures, layout and sizes from the kit. E: invalid button styles, header controls, one-row sections and bespoke toasts already checked. J: grouping, labels and when to extend the kit. |
| `apps/web/src/effect/AGENTS.md` | 439 | R: compiler invocation and strictness. E: React only at the two island adapters. J: reading the pinned API guide when porting a component. |
| `docs/architecture.md` | 56,779 | R: route tables, frame variants, status names, timing, layout and agent bindings. E: wire validity, replay and compatibility tests. J: ownership, trust and cross-process consistency semantics. |
| `docs/automations.md` | 10,438 | R: trigger shapes, intervals, limits, routes and row columns. E: scheduling, validation, deduplication and dispatch in core and Worker probes. J: event intent, time zones, compatibility and ownership. |
| `docs/autonomy.md` | 19,382 | R: tools, states, hooks and gate configuration. E: testable lifecycle and subscription policy. J: user authorization, ownership and why bridge events wake an agent. |
| `docs/boat.md` | 10,371 | R: lifecycle calls, timeout and image configuration. E: provider selection and start/sleep/resume state machines. J: account ownership, cost tradeoffs and sign-in/setup. |
| `docs/builds.md` | 13,380 | R: API fields, states and tool arguments. E: draft revisions, required variables and rebuild transitions. J: approval, rebuild drift and runtime fidelity. |
| `docs/cloud.md` | 7,667 | R: plan constants, route/data shapes and roles. E: identity and access policy in Worker gates. J: tenancy boundaries and workspace-routing rationale. |
| `docs/computer-use.md` | 10,806 | R: current tool and overlay details. E: admission and file/command scope rules. J: ADR alternatives, spike evidence, threat boundaries and consequences. |
| `docs/crew.md` | 7,740 | R: tools and role matrix, transcript fields and visual details. E: permissions and settlement in runtime. J: delegation, message authority and interaction intent. |
| `docs/debugging.md` | 3,016 | R: inspection queries and tool args. E: redaction and expiry are runtime responsibilities. J: when to inspect and what evidence counts. |
| `docs/desktop.md` | 19,984 | R: Tauri interface, appearance constants and build scripts. E: handshake, window contracts and build wiring. J: OS behavior, unfocused native verification and recovery. |
| `docs/development.md` | 6,716 | R: tree, command and CI catalog, configuration, Hono wiring and lint limit. E: format/lint/type/test enforcement in CI. J: test choice and selecting a representative dev target. |
| `docs/effect-ui-migration.md` | 16,586 | R: pinned package versions, primitive inventory and compiler options. E: isolate React imports, check optional-property types. J: migration sequence, lazy boundary, measured bundle tradeoff and feature gaps. |
| `docs/env.md` | 6,181 | R: default values and setting shapes. E: companion variable names checked against configuration. J: operational purpose, safe use and backups. |
| `docs/errors.md` | 1,924 | R: discriminator, codes and envelope shapes. E: union exhaustiveness and retry policy are code. J: safe error messages and which policy decision belongs to a new code. |
| `docs/feedback.md` | 2,012 | R: required report fields, categories and quotas. E: schema, scrubbing and rate limiting on the Worker. J: public destination and when to use a scratch repo. |
| `docs/github.md` | 5,176 | R: token details, limits and callbacks. E: scoping, refresh and rate budgeting in executable code. J: identity/ownership, external provisioning and failure recovery. |
| `docs/local-access.md` | 7,899 | R: operation schemas and endpoint fields. E: companion and Worker enforce admission. J: relay/owner responsibilities and consent. |
| `docs/local-dorks.md` | 5,327 | R: start/resume paths and environment flags. E: permissions and process lifecycle. J: when the box differs from cloud, compatibility and machine ownership. |
| `docs/mcp.md` | 4,601 | R: transport shapes and OAuth endpoints. E: credential visibility, proxy and refresh logic. J: choosing transport, scope and fallback. |
| `docs/mobile.md` | 15,820 | R: route and frame payloads, UI contracts and versions. E: pairing, identity, handoff and release workflows. J: deployment topology and desktop/iPhone ownership. |
| `docs/modes.md` | 3,057 | R: mode table, tool reach and payload fields. E: role gates and compatibility defaults. J: worker authority and mode selection rationale. |
| `docs/move-to-cloud.md` | 6,327 | R: exported fields and upload formats. E: schema, completeness and cryptographic binding. J: excluded worktrees and import/commit implications. |
| `docs/onboarding.md` | 7,511 | R: step names, chrome and API details. E: shared primitives, validation and resumable flow. J: sequence, product decisions and layout hierarchy. |
| `docs/releasing.md` | 6,593 | R: workflow job, artifact and version names. E: synchronized metadata, signature/attestation checks and release automation. J: user-visible bumps, publish timing and recovery. |
| `docs/secure-inputs.md` | 5,491 | R: request/response fields and statuses. E: schema, expiry and reference resolution. J: authorization boundaries, supported workflows and threat limitations. |
| `docs/services.md` | 13,878 | R: tool and recipe schemas, evidence and status fields. E: startup and live traffic gating in bridge code. J: what qualifies as meaningful evidence and what must use isolated data. |
| `docs/session-forks.md` | 3,456 | R: provider commands where now implemented. E: protocol adapter behavior. J: versioned experiment evidence and provider gaps. |
| `docs/shipping.md` | 10,908 | R: events, status fields, polling limits and card layout. E: transitions and deploy attribution in Worker. J: live health decision, unsupported deployment styles and future scope. |
| `docs/skills.md` | 4,725 | R: source parser, sync, limits and path layout. E: input validation, sandbox sync and precedence tests. J: user install/update and cross-provider UX. |
| `docs/verification-fidelity.md` | 1,415 | R: snapshot and environment states. E: branch isolation, migration and traffic gating. J: production fidelity limits and deciding which checks require masked data. |
| `infra/bridge/CHANGELOG.md` | 995 | J: release record or release contribution guidance for people. |
| `infra/bridge/README.md` | 35,849 | R: command, flag, state-file, tool, wire and provider inventories. E: CLI parser, typed tool registry and protocol tests. J: operator setup, debugging and provider operational caveats. |
| `infra/bridge/skills/prod-like-data/SKILL.md` | 4,020 | R: managed platform and proposal schema details. E: masking and data-source admission, check served links. J: safe data selection, consent, custody and fail-closed handling. |
| `infra/bridge/skills/prod-like-data/references/sanitize.md` | 2,810 | E: content detection and redaction on known schemas, private diagnostics. J: arbitrary export classification and when to refuse use. A sample scan that can emit contents is removed. |
| `infra/bridge/skills/prod-like-data/references/shape.md` | 2,606 | E: fixed seed and idempotent generator within target repo. J: relevant distributions, tails, representative queries and synthetic edge cases. |
| `infra/bridge/skills/verification/SKILL.md` | 2,574 | R: runner lifecycle and recipe schema. E: observation shape, traffic and masked branch guards. J: choosing checks and test dependencies, reporting blockers and evidence. |
| `infra/snapshot/README.md` | 4,046 | R: installer layout, versions and command options. E: installation ordering and smoke checks. J: how to build, own and troubleshoot images. |
| `packages/core/CHANGELOG.md` | 2,207 | J: release record or release contribution guidance for people. |
| `packages/shared/CHANGELOG.md` | 1,791 | J: release record or release contribution guidance for people. |
| `packages/ui/README.md` | 7,831 | R: installed components, tokens and constraints already in CSS. E: shadow/weight rules, contrast measurement, shared lint. J: design intent and updating shared primitives. |

## Embedded product instructions

These sources were inspected separately from contributor guidance. They ship to other repositories' sessions and were held constant in the coding trial.

| Source | Claim groups |
| --- | --- |
| `infra/bridge/src/guidance.ts` | R: tool interfaces, answer-length limits and cloud/local behavior supported by the runtime. E: done gates and role checks. J: final answer for a reader who missed activity, delegation, cross-thread authority and local computer etiquette. |
| `infra/bridge/src/mcp-skills.ts` | R: verification, machine-draft mechanics and approval state. E: tool schemas, draft state and resource manifests. J: when to propose a durable setup fix, what to validate and when to leave setup alone. |
| `packages/shared/src/feedback.ts` | R: required fields, labels and limits. E: data validation, redaction and issue rendering. J: when to report and how to explain a problem safely. |

## Decisions outside the task sample

The remaining root lines cover confidentiality, secret ownership, PR workflows, releases and headless checks. The evaluation did not ask a trial to exercise those decisions. Built-in Verification and Prod-like data skills are product resources. Their workflow and privacy judgments remain available on demand. The pruning removes duplicate tool mechanics and an unavailable traffic tool, and the MCP suite now checks that resource links resolve. Technical decisions, operator references and public docs remain accessible as reference material. The [scorecard](guidance-ablation.md) records measured exposure and the limits of the sample.
