# Next on its own, to develop and try it (docker-compose.dev.yml builds it). To
# self-host, run Cronum Work (https://github.com/cronumstudio/work), which includes it.
# Minimal image: the app has no npm dependencies (it uses the built-in node:sqlite).
FROM node:24-alpine

# tzdata: so "today" and the date of each step match your timezone.
# su-exec: to drop privileges after fixing the data volume.
ENV TZ=UTC
RUN apk add --no-cache tzdata wget su-exec

LABEL org.opencontainers.image.title="Next" \
      org.opencontainers.image.description="Log of your projects' progress: what was done and what the next step is" \
      org.opencontainers.image.source="https://github.com/cronumstudio/next" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

WORKDIR /app

# Only the application code.
COPY package.json ./
COPY server ./server
COPY public ./public
COPY scripts ./scripts
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh

# Data lives in a volume so it survives updates.
ENV DATA_DIR=/data \
    NODE_ENV=production \
    PORT=3458 \
    HOST=0.0.0.0
# The code in /app stays owned by root: the app can read it but not change it.
RUN mkdir -p /data && chown node:node /data

# It starts as root only to fix the permissions of /data; the entrypoint
# switches right away to the "node" user (or the PUID/PGID you set).
EXPOSE 3458
VOLUME ["/data"]

# It reads $PORT instead of a fixed number, so overriding the port can't
# silently break the health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
