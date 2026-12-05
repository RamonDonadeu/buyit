# syntax=docker/dockerfile:1
# Build context: the repository root (docker build -f apps/api/Dockerfile .)

FROM rust:1-bookworm AS build
WORKDIR /src
COPY apps/api/Cargo.toml apps/api/Cargo.lock ./
COPY apps/api/migrations ./migrations
COPY apps/api/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked \
 && cp target/release/listacompra-api /listacompra-api \
 && mkdir -p /data/photos

# glibc + CA certificates, no shell; runs as an unprivileged user.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /listacompra-api /usr/local/bin/listacompra-api
# A new volume mounted here takes this ownership, so the unprivileged user can write to it.
COPY --from=build --chown=65532:65532 /data/photos /data/photos
# Few malloc arenas keep RSS low with tokio's worker threads.
ENV PORT=3000 \
    MALLOC_ARENA_MAX=2 \
    PHOTOS_DIR=/data/photos \
    LOG_LEVEL=info
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["/usr/local/bin/listacompra-api", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/listacompra-api"]
# Applies migrations, then serves. Other commands: migrate, ingest <mercadona|consum|all>, categories.
CMD ["serve"]
