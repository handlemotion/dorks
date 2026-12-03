# Verification fidelity

A verification runs one candidate. Its evidence is the behavior the agent exercised against the running software. The agent chooses what to exercise, and the runtime records requests made through the verification URL.

- The candidate starts from a separate checkout of the exact commit or a snapshot of the uncommitted tree. The startup recipe can reuse the project's release build and entry point.
- A configured masked production parent supplies one fresh database branch per run. It preserves representative schema, cardinality and relationships. The candidate migrates its own branch before use. The environment stage shows when the run has no masked branch.
- The process starts with a fresh home directory and the run's explicit connection variables. Use test instances for queues, storage, mail, payments, and webhooks in the startup recipe. Outbound traffic is not intercepted by the runner.
- The box's machine, ports and dependencies can differ from deployment. Verify those differences separately when they matter to the change. Inspect run-specific Sentry telemetry where available.
- The Worker records the agent's expected and observed behavior, references to evidence, and result. The GitHub check is attached to the candidate commit. The post-deploy ship check still examines the deployed app.

See [Services and live verification](services.md) for the developer workflow.
