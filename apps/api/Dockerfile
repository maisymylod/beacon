# syntax=docker/dockerfile:1

# Node 24 rather than 25: Prisma supports 20.19+, 22.12+ and 24+, and pinning the
# same major here as .nvmrc and CI keeps all three environments identical.
FROM node:24-slim AS build
WORKDIR /repo

RUN corepack enable

# Manifests first, so a dependency install is only redone when a manifest
# actually changes rather than on every source edit.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/prompts/package.json packages/prompts/
COPY apps/api/package.json apps/api/

COPY packages ./packages
COPY apps/api ./apps/api

# Scripts stay enabled. better-sqlite3 builds its native binding in an install
# script, and skipping it produces an image that starts and then dies on a
# missing better_sqlite3.node. The root postinstall builds each package through
# its own tsconfig rather than a root `tsc -b`, so it does not need the web app
# that this image deliberately omits.
RUN pnpm install --frozen-lockfile

FROM node:24-slim AS runtime
WORKDIR /repo

RUN corepack enable \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /repo ./

ENV NODE_ENV=production
EXPOSE 8787

# Migrations run at start rather than at build: the database is a mounted volume
# that does not exist when the image is built.
CMD ["sh", "-c", "pnpm --filter @beacon/api db:deploy && pnpm --filter @beacon/api seed && node apps/api/dist/src/server.js"]
