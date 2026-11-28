# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.25.0

FROM base AS build
ARG API_URL=http://127.0.0.1:4000
ENV API_URL=${API_URL} NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && rm -rf .pnpm-store

FROM base AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app /app
USER node
CMD ["pnpm", "--filter", "@quill/web", "exec", "next", "start", "--hostname", "::"]
