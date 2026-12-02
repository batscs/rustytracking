# syntax=docker/dockerfile:1.7

# ---- Dashboard (React) ----
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- Server (Rust, static musl binary) ----
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /app
COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY tracker ./tracker
COPY --from=web /web/dist ./web/dist
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked \
 && cp target/release/rustytracking /rustytracking

# ---- GeoLite2 city database (same source Umami uses) ----
FROM alpine:3.22 AS geo
ARG GEO_DATABASE_URL=https://raw.githubusercontent.com/GitSquared/node-geolite2-redist/master/redist/GeoLite2-City.tar.gz
RUN apk add --no-cache curl tar \
 && mkdir -p /geo /tmp/geo \
 && curl -fsSL "$GEO_DATABASE_URL" -o /tmp/geo.tar.gz \
 && tar -xzf /tmp/geo.tar.gz -C /tmp/geo \
 && find /tmp/geo -name '*.mmdb' -exec mv {} /geo/GeoLite2-City.mmdb \; \
 && test -f /geo/GeoLite2-City.mmdb

# ---- Runtime ----
FROM alpine:3.22
LABEL org.opencontainers.image.source="https://github.com/batscs/rustytracking" \
      org.opencontainers.image.description="Lightweight, Umami-compatible web analytics in Rust" \
      org.opencontainers.image.licenses="MIT"
RUN apk add --no-cache ca-certificates tzdata su-exec \
 && adduser -D -H -u 1001 rusty \
 && mkdir -p /app/data \
 && chown rusty:rusty /app/data
COPY --from=build /rustytracking /usr/local/bin/rustytracking
COPY --from=geo /geo /app/geo
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
WORKDIR /app
ENV DATA_DIR=/app/data \
    GEOLITE_DB_PATH=/app/geo/GeoLite2-City.mmdb \
    PORT=3000
VOLUME ["/app/data"]
EXPOSE 3000
# Starts as root only to fix ownership of mounted folders, then runs as user "rusty" (1001).
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/heartbeat >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["/usr/local/bin/rustytracking"]
