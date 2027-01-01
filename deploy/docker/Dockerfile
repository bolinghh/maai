# Multi-stage build for ultra-lightweight NAS Docker image (~15-20 MB)
FROM rust:1.86-bookworm AS builder
WORKDIR /src

COPY Cargo.toml ./
COPY crates/maai-core ./crates/maai-core
COPY crates/maai-server ./crates/maai-server

# Build only maai-server (strip workspace members not needed for NAS)
RUN printf '[workspace]\nresolver = "2"\nmembers = ["crates/maai-core", "crates/maai-server"]\n' > Cargo.toml.nas \
    && sed -n '/^\[workspace\.package\]/,$p' Cargo.toml >> Cargo.toml.nas \
    && mv Cargo.toml.nas Cargo.toml \
    && cargo build --release --bin maai-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=builder /src/target/release/maai-server /usr/local/bin/maai-server

ENV MAAI_PORT=17890 \
    MAAI_DATA_DIR=/data \
    MAAI_CACHE_DIR=/cache \
    MAAI_BOOKS_DIR=/books \
    MAAI_NAME=Maai-NAS

VOLUME ["/books", "/data", "/cache"]
EXPOSE 17890

ENTRYPOINT ["/usr/local/bin/maai-server"]
