# Sandbox runtime for the Paseo Sandbox plugin: one ordinary Paseo daemon plus the agent CLIs it
# can launch. The plugin builds this file as-is; nothing else is copied in, so any builder that
# understands a Dockerfile can build it, and each instruction maps onto another sandbox format.
#
# Runtime contract (what any sandbox format must provide):
#   - Paseo daemon ${PASEO_VERSION} started as the unprivileged user `paseo` (uid 1000), which also
#     runs every launched agent, terminal and git command
#   - PASEO_PASSWORD from the environment authenticates every daemon client
#   - /home/paseo is the only persistent path: daemon identity, agent logins, project checkouts
#   - claude, codex, opencode, omp (which runs on bun) and gh on PATH; credentials arrive only
#     through the environment, or from a host folder mounted over the tool's own state folder
#   - git and gh read GITHUB_TOKEN for github.com
#   - outbound network to the Paseo relay; no inbound port is needed
ARG PASEO_VERSION=0.20.3
FROM ghcr.io/getpaseo/paseo:${PASEO_VERSION}@sha256:209528e2e725895c05de3948cc78e517f207334b306b4f491567bbaa4b1faeeb

# The base entrypoint needs root for first-run volume setup and then drops to `paseo`.
USER root
# gh comes from its release archive, checked against the published checksums.
ARG GH_VERSION=2.106.1
RUN set -eux; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) sum=1bbab1a7006c882dcfb729ea48dd592958b0a681b38da26692018f941955266d ;; \
      arm64) sum=b661012cb007e5bb27ddc95946c1a4280d266f93af0c99cae7623b7480b72024 ;; \
      *) echo "no gh build for $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/gh.tar.gz \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.tar.gz"; \
    echo "$sum  /tmp/gh.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/gh.tar.gz -C /usr/local --strip-components=1 "gh_${GH_VERSION}_linux_${arch}/bin/gh"; \
    rm /tmp/gh.tar.gz
# The base image points HOME and XDG_* at /home/paseo. Installing from there leaves root-owned
# state that a fresh /home/paseo volume inherits, and the agents then cannot write their own logs.
RUN set -eux; \
    export HOME=/root XDG_CONFIG_HOME=/root/.config XDG_DATA_HOME=/root/.local/share \
      XDG_STATE_HOME=/root/.local/state XDG_CACHE_HOME=/root/.cache; \
    npm install --global --no-audit --no-fund --omit=dev \
      @anthropic-ai/claude-code@2.1.332 \
      @openai/codex@0.164.0 \
      opencode-ai@1.19.4 \
      bun@1.4.4 \
      @oh-my-pi/pi-coding-agent@18.12.6; \
    npm cache clean --force; \
    rm -rf /root/.cache /root/.local /root/.npm; \
    git config --system 'credential.https://github.com.helper' \
      '!f() { test "$1" = get && test -n "$GITHUB_TOKEN" && echo username=x-access-token && echo "password=$GITHUB_TOKEN"; }; f'; \
    test -z "$(find /home/paseo -user root -print -quit)"

# The sandbox is reached through the relay, so the bundled web UI has no audience.
ENV PASEO_WEB_UI_ENABLED=false
