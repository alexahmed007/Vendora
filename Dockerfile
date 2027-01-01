# syntax=docker/dockerfile:1

# ── build: compile TypeScript, then drop dev and optional (native DB) packages ──────────
# Optional database packages (better-sqlite3, mysql2) are skipped on purpose: production uses MongoDB or
# PostgreSQL. Image work (logo watermark, duplicate-photo detection) uses sharp, which ships prebuilt native
# binaries: npm treats those platform packages as optional, so the linux-x64 build is added explicitly below.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=optional
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --omit=optional
# sharp's native build for this image (linux x64, glibc). Keep these versions in step with the pinned sharp in package.json.
RUN npm install --no-save --no-package-lock --omit=optional @img/sharp-linux-x64@0.35.6 @img/sharp-libvips-linux-x64@1.3.5

# ── runtime ───────────────────────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8000 \
    NODE_OPTIONS=--max-old-space-size=350
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
