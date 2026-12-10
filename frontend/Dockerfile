# syntax=docker/dockerfile:1
FROM node:22-alpine AS assets
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund \
    && mkdir -p /vendor/three/addons/controls \
    && cp node_modules/three/build/three.module.js node_modules/three/build/three.core.js node_modules/three/LICENSE /vendor/three/ \
    && cp node_modules/three/examples/jsm/controls/OrbitControls.js /vendor/three/addons/controls/

FROM nginx:1.28-alpine
RUN apk add --no-cache openssl
COPY infra/frontend/default.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 infra/frontend/tls.sh /docker-entrypoint.d/05-fanzone-tls.sh
COPY frontend/public/ /usr/share/nginx/html/
COPY frontend/src/stadium/ /usr/share/nginx/html/stadium/
COPY --from=assets /vendor/ /usr/share/nginx/html/vendor/
