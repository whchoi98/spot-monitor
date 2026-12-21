# Spot Monitor: the API server with the built browser files, and the collection CLI the CronJobs run.
#
# The base image is pinned by the digest of its multi-architecture index, so the same
# Dockerfile gives the same base on every build. To move to a newer base, read the digest
# with `docker buildx imagetools inspect public.ecr.aws/docker/library/node:24-bookworm-slim`.
ARG NODE=public.ecr.aws/docker/library/node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# Build stage: every dependency (TypeScript and Vite are development dependencies), then the
# five server packages and the browser files.
FROM ${NODE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/store/package.json packages/store/
COPY packages/forecast/package.json packages/forecast/
COPY packages/collector/package.json packages/collector/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY scripts/check-web-dist.mjs scripts/
# The compiled tests stay behind: they import a test runner the run stage does not have.
RUN npm run build && find packages -path '*/dist/*' -name '*.test.*' -delete

# Run stage: the production dependencies of the server and the collector, and the built files.
# Nothing is written at run time, so a Pod runs with a read-only root file system.
# NODE_ENV=production is what makes the server refuse DEV_AUTH, whatever a manifest sets.
FROM ${NODE}
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/store/package.json packages/store/
COPY packages/forecast/package.json packages/forecast/
COPY packages/collector/package.json packages/collector/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
# The browser packages (React, the charts) are already inside packages/web/dist.
RUN npm ci --omit=dev --no-audit --no-fund -w @spot-monitor/api -w @spot-monitor/collector && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/store/dist packages/store/dist
COPY --from=build /app/packages/forecast/dist packages/forecast/dist
COPY --from=build /app/packages/collector/dist packages/collector/dist
COPY --from=build /app/packages/api/dist packages/api/dist
COPY --from=build /app/packages/web/dist packages/web/dist
# Run in a Pod to check the role's Bedrock permissions: node scripts/bedrock-check.mjs
COPY scripts/bedrock-check.mjs scripts/
USER 65532:65532
EXPOSE 8080
# A CronJob runs the same image with: node packages/collector/dist/cli.js <job>
CMD ["node", "packages/api/dist/server.js"]
