# Stage 1: Build optimized static Vite bundle
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
RUN npm run build

# Stage 2: Maintained unprivileged slim Alpine Nginx serving only dist/
FROM nginx/nginx-unprivileged:stable-alpine-slim AS runner

# Patch OS packages to latest Alpine security releases, then drop back to non-root UID 101
USER root
RUN apk upgrade --no-cache
USER 101

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
