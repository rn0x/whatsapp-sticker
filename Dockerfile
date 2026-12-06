# syntax=docker/dockerfile:1.7
# ---------------------------------------------------------------------------
# Build stage: install exact dependencies (with native build tooling available
# in case a prebuilt binary is not published for the target Node version).
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS deps

WORKDIR /app

# Chromium is provided by the runtime image, so do not let Puppeteer download
# a second copy during `npm ci`.
ENV PUPPETEER_SKIP_DOWNLOAD=true

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        python3 \
        make \
        g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npm cache clean --force

# ---------------------------------------------------------------------------
# Runtime stage: Node 24 + Debian Chromium + tini for correct signal handling.
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    CHROME_NO_SANDBOX=true \
    DATA_DIR=/app/data \
    AUTH_DATA_PATH=/app/.wwebjs_auth \
    ENABLE_HTTP=true \
    HTTP_HOST=0.0.0.0 \
    HTTP_PORT=3000

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        chromium \
        fonts-liberation \
        fonts-noto-color-emoji \
        tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Labels and the optional ONNX weights. The weights are not in git; download
# them into models/nsfw/ before `docker build`, or bind-mount the directory and
# set NSFW_MODEL_PATH. See docs/NSFW_FILTER.md.
COPY models ./models

# The bot runs as the unprivileged `node` user. Both persistent directories must
# be writable; when named volumes are used Docker preserves this ownership on
# first mount.
RUN mkdir -p /app/data /app/.wwebjs_auth /app/logs \
    && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/index.mjs"]
