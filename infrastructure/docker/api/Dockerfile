FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN pnpm install --frozen-lockfile --filter @lostloop/shared... --filter @lostloop/api...

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN pnpm --filter @lostloop/shared build && pnpm --filter @lostloop/api build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/packages/shared/package.json ./packages/shared/
COPY --from=base /app/packages/shared/dist ./packages/shared/dist
COPY --from=base /app/apps/api/package.json ./apps/api/
COPY --from=base /app/apps/api/dist ./apps/api/dist
COPY --from=base /app/apps/api/src/db/migrations ./apps/api/dist/db/migrations
COPY --from=base /app/apps/api/src/db/migrations ./apps/api/src/db/migrations
COPY --from=base /app/apps/api/node_modules ./apps/api/node_modules

COPY infrastructure/docker/api/start.sh ./apps/api/start.sh
RUN mkdir -p /app/uploads/evidence && sed -i 's/\r$//' /app/apps/api/start.sh && chmod +x /app/apps/api/start.sh && chown -R node:node /app
USER node

WORKDIR /app/apps/api
EXPOSE 4000
CMD ["./start.sh"]
