# Joomla site agent: pi coding agent + Matrix bridge + tools to manage a live Joomla site.
ARG NODE_IMAGE=node:22-trixie-slim

# ---- build the bridge --------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /build
COPY bridge/package.json bridge/package-lock.json ./
# Lifecycle scripts are off; only the Matrix crypto module needs its install step (prebuilt binary).
RUN npm ci --ignore-scripts \
 && npm rebuild @matrix-org/matrix-sdk-crypto-nodejs
COPY bridge/tsconfig.json ./
COPY bridge/src ./src
RUN npx tsc -p . && npm prune --omit=dev --ignore-scripts

# ---- runtime -----------------------------------------------------------------
FROM ${NODE_IMAGE}
ARG WITH_BROWSER=1
ARG PLAYWRIGHT_VERSION=1.66.0
ENV AGENT_HOME=/opt/agent \
    AGENT_SCRIPTS=/opt/agent/scripts \
    WORK_DIR=/work \
    DATA_DIR=/data \
    PI_CODING_AGENT_DIR=/data/pi \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git just lftp openssh-client curl ca-certificates jq rsync 7zip php-cli python3 \
      tini less procps diffutils findutils \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /build/dist /opt/agent/bridge/dist
COPY --from=build /build/node_modules /opt/agent/bridge/node_modules
COPY --from=build /build/package.json /opt/agent/bridge/package.json
RUN ln -s /opt/agent/bridge/node_modules/.bin/pi /usr/local/bin/pi

COPY scripts /opt/agent/scripts
COPY workspace-template /opt/agent/workspace-template
RUN chmod +x /opt/agent/scripts/*.sh /opt/agent/scripts/*.py

# Optional headless Chromium for `just screenshot` (own directory, so its node_modules stay separate).
RUN if [ "$WITH_BROWSER" = "1" ]; then \
      mkdir -p /opt/agent/browser && cd /opt/agent/browser \
      && cp /opt/agent/scripts/screenshot.mjs . \
      && npm init -y >/dev/null \
      && npm install --ignore-scripts --no-audit --no-fund "playwright@${PLAYWRIGHT_VERSION}" \
      && npx playwright install --with-deps chromium \
      && rm -rf /var/lib/apt/lists/* /root/.npm; \
    fi

RUN mkdir -p /work /data && chown -R node:node /work /data
# The entrypoint starts as root only to fix volume ownership, then runs everything as PUID:PGID (default 1000 = node).
WORKDIR /work
VOLUME ["/work", "/data"]

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/opt/agent/scripts/entrypoint.sh"]
