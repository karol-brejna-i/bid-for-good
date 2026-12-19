# Single-instance container. Mount a persistent volume at /data.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY seed ./seed
COPY scripts ./scripts
# Build identity is validated and baked into a manifest (no runtime env, no git in the image).
ARG APP_COMMIT
ARG APP_TAG=
RUN node -e ' \
  const c = process.env.APP_COMMIT || "", t = process.env.APP_TAG || ""; \
  if (!/^[0-9a-f]{40}$/.test(c)) { console.error("APP_COMMIT build arg is required: a lowercase 40-hex commit SHA. Build with app/deploy/build-image.sh <git-ref>."); process.exit(1); } \
  if (t && !/^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(t)) { console.error("APP_TAG must be empty or a release tag like v1.2.3"); process.exit(1); } \
  require("fs").writeFileSync("/app/build-info.json", JSON.stringify({ tag: t || null, commit: c, dirty: false })); \
'
EXPOSE 8080
VOLUME ["/data"]
CMD ["node", "src/server.ts"]
