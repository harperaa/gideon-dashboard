FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
# Purge CLI (scripts/purge-own-data.mjs) and the shared core it runs from source.
COPY --from=build /app/scripts/purge-own-data.mjs ./scripts/
COPY --from=build /app/src/lib/purge ./src/lib/purge
EXPOSE 3000
CMD ["node_modules/.bin/next", "start"]
