# syntax=docker/dockerfile:1

FROM node:20-alpine AS builder
WORKDIR /workspace

RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=backend --include-workspace-root

COPY backend ./backend
RUN npm run build -w backend

FROM node:20-alpine AS runner
WORKDIR /workspace

ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN apk add --no-cache python3 make g++ \
  && npm ci --omit=dev --workspace=backend --include-workspace-root \
  && apk del python3 make g++ \
  && npm cache clean --force

WORKDIR /workspace/backend

COPY --from=builder /workspace/backend/dist ./dist
COPY --from=builder /workspace/backend/.sequelizerc ./.sequelizerc
COPY --from=builder /workspace/backend/src/config/database.js ./src/config/database.js
COPY --from=builder /workspace/backend/src/db/migrations ./src/db/migrations
COPY --from=builder /workspace/backend/docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x ./docker-entrypoint.sh && mkdir -p /tmp/logs /tmp/uploads

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/health || exit 1

ENTRYPOINT ["/workspace/backend/docker-entrypoint.sh"]
