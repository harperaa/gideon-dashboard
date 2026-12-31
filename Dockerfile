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
COPY --from=build /app/scripts/serve.mjs /app/scripts/close-upgrades.mjs ./scripts/
# The terms of the bundled MITRE data go with it.
COPY --from=build /app/src/lib/attack/LICENSE-*.txt ./licenses/
# The dashboard listens on 127.0.0.1 unless told otherwise. In a container that is the
# container itself, and a published port would reach nothing. So the image opts in to the
# container's interfaces; who can reach it is decided by the published address, which must
# stay on the host's loopback: "127.0.0.1:3000:3000", never "3000:3000".
ENV DASHBOARD_HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "scripts/serve.mjs", "start"]
