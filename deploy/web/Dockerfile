# Build context: repository root (npm workspaces, lockfile at the root).
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
# All workspaces are copied so the root lockfile matches whatever apps/ contains.
COPY apps ./apps
RUN npm ci --workspace apps/mobile --include-workspace-root --no-audit --no-fund

ARG EXPO_PUBLIC_API_URL=/api
ARG EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=
ENV EXPO_PUBLIC_API_URL=$EXPO_PUBLIC_API_URL \
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=$EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID \
    NODE_ENV=production
RUN npm run build:web --workspace apps/mobile

FROM nginx:1.27-alpine
COPY deploy/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/mobile/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
