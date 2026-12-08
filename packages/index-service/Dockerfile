# One image for the read API and every job. The command picks the entry:
#   node dist/server.js   read API (default)
#   node dist/crawl.js | scan.js | sign.js   Cloud Run jobs
#   node dist/migrate.js | admin.js          run by an operator
# Build from the repository root: docker build -f packages/index-service/Dockerfile .
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/index-service/package.json packages/index-service/package.json
RUN pnpm install --frozen-lockfile --filter "@harness-kit/index-service..."
COPY packages/shared packages/shared
COPY packages/core packages/core
COPY packages/index-service packages/index-service
RUN pnpm --filter @harness-kit/shared build && pnpm --filter @harness-kit/core build && pnpm --filter @harness-kit/index-service build

FROM node:24-alpine AS prod-deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/index-service/package.json packages/index-service/package.json
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@harness-kit/index-service..."

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prod-deps --chown=node:node /app ./
COPY --from=build --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=node:node /app/packages/core/package.json ./packages/core/package.json
COPY --from=build --chown=node:node /app/packages/core/dist ./packages/core/dist
COPY --from=build --chown=node:node /app/packages/index-service/package.json ./packages/index-service/package.json
COPY --from=build --chown=node:node /app/packages/index-service/dist ./packages/index-service/dist
COPY --from=build --chown=node:node /app/packages/index-service/migrations ./packages/index-service/migrations
COPY --from=build --chown=node:node /app/packages/index-service/seeds.json ./packages/index-service/seeds.json
USER node
WORKDIR /app/packages/index-service
EXPOSE 8080
CMD ["node", "dist/server.js"]
