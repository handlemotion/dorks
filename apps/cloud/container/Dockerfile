# Coordinator dork ("mode: nerd") and Antigravity sign-in container image for Cloudflare Containers (basic, 1 GiB).
# Built by Wrangler after `build.command` copies the matching `@dorks/bridge` bundle into `.bridge/dorks-bridge.bin`.
# To build manually from `apps/cloud`:
#   pnpm --filter @dorks/bridge build && mkdir -p container/.bridge && cp ../../infra/bridge/dist/cli.mjs container/.bridge/dorks-bridge.bin
#   docker build -t dorks-nerd-container ./container
FROM node:24-trixie-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    gzip \
    procps \
    tar \
    util-linux \
  && rm -rf /var/lib/apt/lists/*

# Unprivileged user that runs `agy acp`, `claude`, `codex` and git via `dorks-bridge`'s `CLAUDE_RUN_AS` (`setpriv`).
# Keeping `dorks-bridge` (and the entrypoint) as root prevents the agent child from reading BRIDGE_SECRET from `/proc`.
RUN useradd -m -s /bin/bash agent \
  && mkdir -p /home/agent/work /var/lib/dorks-bridge \
  && chown -R agent:agent /home/agent \
  && chmod 0711 /var/lib/dorks-bridge

# Claude Code CLI pinned to the same version as `infra/snapshot/boat-install.sh`.
RUN npm install -g @anthropic-ai/claude-code@2.1.330 \
  && npm cache clean --force

# Antigravity CLI (`agy`): Google's official checksum-verified installer (latest, no version pin).
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
  && install -m 0755 /root/.local/bin/agy /usr/local/bin/agy \
  && rm -rf /root/.local /root/.gemini

COPY .bridge/dorks-bridge.bin /usr/local/bin/dorks-bridge
RUN chmod 0755 /usr/local/bin/dorks-bridge \
  && ln -sf dorks-bridge /usr/local/bin/dorks

COPY entrypoint.mjs /usr/local/lib/dorks-container/entrypoint.mjs

# Sanity-check every tool the coordinator and sign-in flow depend on at build time.
RUN node --version \
  && git --version \
  && claude --version \
  && test "$(claude --version | cut -d' ' -f1)" = "2.1.330" \
  && agy --version \
  && dorks --help >/dev/null \
  && command -v setpriv >/dev/null \
  && command -v tar >/dev/null

ENV CONTAINER_CONTROL_PORT=4749 \
    AGENT_USER=agent \
    AGENT_HOME=/home/agent \
    DORKS_STATE_DIR=/var/lib/dorks-bridge \
    DORKS_WORKDIR=/home/agent/work

EXPOSE 4749

ENTRYPOINT ["node", "/usr/local/lib/dorks-container/entrypoint.mjs"]
