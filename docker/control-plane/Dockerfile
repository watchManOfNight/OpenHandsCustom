FROM node:24.22.1-slim
WORKDIR /app
COPY docker/control-plane/package.json docker/control-plane/package-lock.json ./docker/control-plane/
RUN npm ci --ignore-scripts --prefix docker/control-plane
COPY docker/control-plane/*.mjs ./docker/control-plane/
COPY docker/sandbox-mounts.mjs ./docker/
COPY src/api/agent-server-config.ts ./src/api/
COPY config/defaults.json ./config/
EXPOSE 8000
CMD ["node", "docker/control-plane/server.mjs"]
