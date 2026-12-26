# The released Wayline image: the static `wayline` program from a release, on Ubuntu, with the
# `osmium` tool that building map data for several areas needs.
#
# The release workflow builds the program once per processor type (see ../Dockerfile's `binary`
# stage), then builds this image for both from those same files, so the image and the downloads
# hold the same program. It expects the build context to hold:
#
#   amd64/wayline   arm64/wayline   LICENSE
#
# Its RUN steps run as the image's processor type, so building the ARM image on an x86-64 machine
# needs an emulator (QEMU, which the release workflow sets up).

FROM ubuntu:24.04
ARG TARGETARCH
ARG VERSION=unknown
LABEL org.opencontainers.image.title="Wayline server" \
      org.opencontainers.image.description="Search, places, routing and transit for Wayline map apps" \
      org.opencontainers.image.source="https://github.com/Bishop-V/Wayline" \
      org.opencontainers.image.licenses="GPL-3.0-or-later" \
      org.opencontainers.image.version="${VERSION}"
COPY --chmod=0755 ${TARGETARCH}/wayline /usr/local/bin/wayline
COPY LICENSE /usr/share/licenses/wayline/LICENSE
# Where `wayline data sync` writes by default. A new volume mounted here takes this owner.
RUN install -d -o 10001 -g 10001 /var/lib/wayline
# `osmium`, which `wayline data sync` runs to join areas and cut out cities, and the certificates
# it checks downloads against. `wget` is for the health check.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates osmium-tool wget \
    && rm -rf /var/lib/apt/lists/*
# A fixed id with no account, the same as the image built from ../Dockerfile.
USER 10001:10001
# `wayline` reads ./wayline.toml when it exists, so mount a folder holding it here.
WORKDIR /etc/wayline
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8100/healthz || exit 1
ENTRYPOINT ["wayline"]
CMD ["serve"]
