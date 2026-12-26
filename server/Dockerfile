# The Wayline server as a container image: the static `wayline` program on Ubuntu, with the
# `osmium` tool that building map data for several areas needs.
#
# Build from this folder: docker build -t wayline .
# Run it with deploy/compose.yaml and deploy/compose.source.yaml, which put Caddy in front for
# HTTPS; RUNNING.md has the steps. Released images are built from deploy/release.Dockerfile
# instead, around the same binaries as the release downloads.
#
# `docker build --target binary --output type=local,dest=out .` writes just the program to
# out/wayline; the release workflow builds its downloads that way.

FROM rust:1.97.0-alpine AS chef
RUN apk add --no-cache musl-dev
# Use the image's own toolchain without adding the formatter and linter that
# rust-toolchain.toml asks for. Keep this and the tag above in step with that file.
ENV RUSTUP_TOOLCHAIN=1.97.0
RUN cargo install cargo-chef --version 0.1.79 --locked
WORKDIR /src

# The dependencies are built in a layer of their own, from a recipe that changes only when
# Cargo.toml or Cargo.lock do, so a build cache keeps them between changes to the code.
FROM chef AS plan
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS build
COPY --from=plan /src/recipe.json recipe.json
RUN cargo chef cook --release --locked --package wayline-server --recipe-path recipe.json
COPY . .
RUN cargo build --release --locked -p wayline-server --bin wayline \
    && cp target/release/wayline /wayline

FROM scratch AS binary
COPY --from=build /wayline /wayline

FROM ubuntu:24.04
# `osmium`, which `wayline data sync` runs to join areas and cut out cities, and the certificates
# it checks downloads against. `wget` is for the health check.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates osmium-tool wget \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --system --no-create-home --user-group --uid 10001 wayline
# Where `wayline data sync` writes by default. A new volume mounted here takes this owner.
RUN install -d -o 10001 -g 10001 /var/lib/wayline
COPY --from=build /wayline /usr/local/bin/wayline
USER wayline
# `wayline` reads ./wayline.toml when it exists, so mount a folder holding it here.
WORKDIR /etc/wayline
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8100/healthz || exit 1
ENTRYPOINT ["wayline"]
CMD ["serve"]
