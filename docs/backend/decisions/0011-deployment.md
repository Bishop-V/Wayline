# A NixOS module, a container image and a static binary

**Decided:** 14 December 2026, extended 16 December 2026. **Status:** in force.

## Context

Wayline's own host runs NixOS, and other people should be able to run a server in a few commands.

## Decision

A Nix package and NixOS module for Wayline's hosts. For everyone else, one `wayline` command (`init`, `check`, `doctor`, `serve`), a container image with a compose file, and a static Linux binary with a systemd unit. Publishing images and binaries waits for a separate decision.

## Alternatives

Docker Compose only, Kubernetes.

## Cost

Three ways to run the same program to keep working; CI builds the container on every change.

More: [the comparison](../options.md#deployment).
