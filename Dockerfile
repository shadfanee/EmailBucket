# syntax=docker/dockerfile:1

# ── Build ─────────────────────────────────────────────────────────────────
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/services/package.json packages/services/
COPY packages/providers/all/package.json packages/providers/all/
COPY packages/providers/demo/package.json packages/providers/demo/
COPY packages/providers/gmail/package.json packages/providers/gmail/
COPY packages/providers/imap/package.json packages/providers/imap/
COPY packages/providers/outlook/package.json packages/providers/outlook/
COPY apps/server/package.json apps/server/
COPY apps/mcp/package.json apps/mcp/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ── Runtime ───────────────────────────────────────────────────────────────
# The server and MCP apps are bundled into single files, so the runtime image
# needs no node_modules.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    MCP_PORT=3100 \
    DATA_DIR=/data \
    MIGRATIONS_DIR=/app/migrations \
    WEB_DIST_DIR=/app/web
COPY --from=build /app/apps/server/dist ./server
COPY --from=build /app/apps/mcp/dist ./mcp
COPY --from=build /app/apps/web/dist ./web
COPY --from=build /app/packages/db/migrations ./migrations
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080 3100
CMD ["node", "server/server.js"]
