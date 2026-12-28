FROM node:24-slim AS base
# Prisma needs OpenSSL to run migrations. While installing it also looks which version is there, to choose its engine.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS build
WORKDIR /app
COPY backend/package.json backend/package-lock.json backend/
COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm ci --prefix backend && npm ci --prefix frontend
COPY backend backend
COPY frontend frontend
RUN npm run build --prefix frontend && rm -rf frontend/.next/cache
RUN npm prune --omit=dev --prefix backend && npm prune --omit=dev --prefix frontend
RUN cd backend && npx prisma generate

FROM base
COPY --from=build /app /app
# The Telegram sign-in, previews and unfinished uploads are kept in the working directory, so make it a volume
RUN mkdir -p /data /app/frontend/.next/cache && chown node:node /data /app/frontend/.next/cache
VOLUME /data
WORKDIR /data
USER node
# Inside a container 127.0.0.1 is the container itself. Who can connect is decided by the port that is published.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5000 PATH="/app/backend/node_modules/.bin:$PATH"
EXPOSE 5000
HEALTHCHECK --start-period=30s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["sh", "-c", "prisma migrate deploy --config /app/backend/prisma.config.ts && exec tsx /app/backend/src/server.ts --web"]
