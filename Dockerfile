FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS build
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/db/package.json packages/db/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY packages packages
COPY apps apps
RUN pnpm build
RUN pnpm --filter @companion/server deploy --prod --legacy /prod/server

FROM node:24-slim AS runtime
ARG VERSION=v1.0.0
ARG COMMIT_SHA=unknown
ARG BUILD_DATE=unknown
ARG BUILD_TYPE=source
ARG GITHUB_REPO=Yueyanc/ai-companion-cs

LABEL org.opencontainers.image.source="https://github.com/${GITHUB_REPO}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT_SHA}" \
      org.opencontainers.image.created="${BUILD_DATE}"

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3800 \
    WEB_DIST_DIR=/app/web \
    OPS_DATA_DIR=/app/data \
    APP_VERSION="${VERSION}" \
    APP_COMMIT_SHA="${COMMIT_SHA}" \
    APP_BUILD_DATE="${BUILD_DATE}" \
    APP_BUILD_TYPE="${BUILD_TYPE}" \
    APP_GITHUB_REPO="${GITHUB_REPO}" \
    TZ=Asia/Shanghai

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg poppler-utils \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /app/data/backups /app/data/ops \
 && chown -R node:node /app
COPY --from=build --chown=node:node /prod/server ./
COPY --from=build --chown=node:node /app/apps/web/dist ./web

USER node
EXPOSE 3800

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3800/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
