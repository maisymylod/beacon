# syntax=docker/dockerfile:1

FROM node:24-slim AS build
WORKDIR /repo

RUN corepack enable

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/prompts/package.json packages/prompts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

COPY packages ./packages
COPY apps/web ./apps/web

# The frontend needs the shared contract package and nothing else from the
# backend, so apps/api is never copied here. --ignore-scripts for the same
# reason as the API image: the root postinstall builds the whole workspace.
RUN pnpm install --frozen-lockfile --ignore-scripts \
    && pnpm exec tsc -b apps/web \
    && pnpm --filter @beacon/web exec vite build

FROM nginx:1.27-alpine AS runtime
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
