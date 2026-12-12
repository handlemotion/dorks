# durable-harness spike

Runs the crash drills from [docs/research/durable-harness.md](../../docs/research/durable-harness.md) §6. Needs Node 24, pnpm, bubblewrap and
socat. No credentials.

```bash
git clone https://github.com/vercel-labs/durable-harness ~/scratch/dh && cd ~/scratch/dh
git checkout 24a8871
CI=1 pnpm install --frozen-lockfile        # about 3 minutes
git apply /path/to/timing.patch            # optional: prints resume time, log size and model requests for R3
cd packages/harness-claude-code
DH_TEST_LOCAL_SANDBOX=1 npx vitest run test/sandbox-restart.test.ts -t "R1|R2|R3|R5: the driver killed" --reporter=verbose
```

Result on 2026-12-12: 4 passed. R3 printed `resume_ms 946 log_bytes 201325 files 138 model_requests 2`.
