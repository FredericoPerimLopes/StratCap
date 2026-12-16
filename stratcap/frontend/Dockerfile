# syntax=docker/dockerfile:1

FROM node:20-alpine AS builder
WORKDIR /workspace

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=frontend --include-workspace-root

COPY frontend ./frontend
# The response types the frontend shares with the backend.
COPY backend/src/types/apiEnvelope.ts ./backend/src/types/apiEnvelope.ts

ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL

RUN npm run build -w frontend

FROM nginx:alpine AS runner

ENV API_UPSTREAM=backend:8000
ENV NGINX_ENVSUBST_FILTER=^API_UPSTREAM$

COPY --from=builder /workspace/frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=builder /workspace/frontend/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
