# ------------------------------------------------------------------------------------------

FROM node:24-slim AS base
WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Copy dependency-related files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/runtimes/node/package.json backend/runtimes/node/package.json

RUN corepack enable \
    && corepack install --global pnpm@12.14.0

# ------------------------------------------------------------------------------------------

FROM base AS build-deps
# Keep development dependencies independent from application source changes.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# ------------------------------------------------------------------------------------------

FROM build-deps AS prod-deps
# Produce a portable dependency tree containing only the Node server's runtime packages.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @risuai/node-server deploy --legacy --prod /runtime

# ------------------------------------------------------------------------------------------

FROM build-deps AS builder
COPY . .

# The build number changes every release, so keep it after dependency installation.
ARG HAEJEOK_BUILD_NUMBER
ARG HAEJEOK_VITE_STABLE_TAG
ARG HAEJEOK_VITE_LEGAL_CONFIGURED
ENV HAEJEOK_BUILD_NUMBER=${HAEJEOK_BUILD_NUMBER}
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    HAEJEOK_VITE_STABLE_TAG="${HAEJEOK_VITE_STABLE_TAG}" \
    HAEJEOK_VITE_LEGAL_CONFIGURED="${HAEJEOK_VITE_LEGAL_CONFIGURED}" pnpm build

# ------------------------------------------------------------------------------------------

FROM node:24-slim AS runtime
WORKDIR /app

COPY --from=prod-deps /runtime/node_modules /app/node_modules
COPY --from=builder /app/backend/api ./backend/api
COPY --from=builder /app/backend/runtimes/node ./backend/runtimes/node
COPY --from=builder /app/drivers ./drivers
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/dist ./dist

ENV NODE_ENV=production
EXPOSE 6001

CMD ["node", "backend/runtimes/node/server.ts"]

# ------------------------------------------------------------------------------------------
