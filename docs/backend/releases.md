# Releases and updates

How the `wayline` server program gets version numbers, how a release is made, and how someone running a server moves to a newer one. Until now operators built from the repository and updated by pulling and rebuilding. With releases they pick a version, and updating is picking a newer one.

## What has a version

Four things change on their own schedules, so each keeps its own version. Only the first is released from here.

| Thing | Version | Where it is set | Released as |
| --- | --- | --- | --- |
| The server program, `wayline` | Semantic version, such as `0.2.1` | `version` in [server/Cargo.toml](../../server/Cargo.toml) | A Git tag `v0.2.1`, a GitHub release, a container image and two Linux downloads |
| The API | A path version, `v1` | `API_VERSION` in `wayline-server` | Nothing of its own. A server release says which API versions it serves (`wayline version`, `GET /meta`) |
| Data | Date and sources, such as `2027-01-08-planet-3f2a` | The data build ([data releases](data.md#data-releases)) | A data release, separate from program releases. Each program release says which place store schema it reads |
| The web and Android apps | The web app has no version field in [`package.json`](../../package.json); Android has `versionName` | `package.json`, `android/app/build.gradle.kts` | The web app is not included in the server release workflow and is deployed separately; Android is not released here |

### What the server's numbers mean

Versions follow [semantic versioning](https://semver.org).

- **Before 1.0** (now): the middle number goes up for anything an operator has to act on, such as a renamed setting, a new required setting or a step in the release's **Upgrade steps**. The last number is for fixes and additions that need nothing from the operator.
- **From 1.0**: the first number goes up for those breaking changes, the middle for new features, the last for fixes.
- **Test releases** carry a suffix, such as `0.3.0-rc.1`. They are marked as pre-releases on GitHub and never become `latest`.

The API version moves separately and much more slowly. Inside `v1` CI already refuses breaking changes. A future `v2` would be served beside `v1` for a while, and the release that adds it says so.

## The changelog

[server/CHANGELOG.md](../../server/CHANGELOG.md) lists what changed for people running a server, newest first, in the [Keep a Changelog](https://keepachangelog.com) form. A pull request that changes what an operator sees (a setting, an endpoint, a command, a migration) adds a line under **Unreleased** in the same pull request.

Each release's section has these headings, leaving out any with nothing under them:

- **Upgrade steps:** anything to do beyond installing the new version: settings to add or rename, a data release to fetch. Empty for most releases.
- **Added**, **Changed**, **Fixed**, **Removed**, **Security**.
- **API:** additions to `v1`, or a new API version.

The release's page on GitHub shows that section as it is.

## Making a release

1. On a branch, run `cargo xtask release 0.2.0` in `server/`. It checks that the version is newer than the current one, sets it in `server/Cargo.toml` and `Cargo.lock`, and turns **Unreleased** in the changelog into a dated `0.2.0` section with an empty **Unreleased** above it. It refuses when **Unreleased** has nothing in it.
2. Open a pull request with that change. Its checks are the usual ones, plus a full dry run of the release workflow, which builds every download and the image without publishing anything.
3. Once it's merged, tag the merge commit and push the tag:

   ```sh
   git tag -a v0.2.0 -m "wayline 0.2.0"
   git push origin v0.2.0
   ```

The tag starts the release workflow, [.github/workflows/release.yml](../../.github/workflows/release.yml):

1. **Check:** the tag must match the version in `server/Cargo.toml`, and the changelog must have a section for it, which becomes the release notes. The notes end with short install and update steps for that version.
2. **Build:** the program is built as a static Linux binary on an x86-64 machine and on an ARM machine, from the same `Dockerfile` the container check uses, and each is run once to check that it starts.
3. **Package:** each binary goes in `wayline-0.2.0-x86_64-linux.tar.gz` or `wayline-0.2.0-aarch64-linux.tar.gz` with the licence, the example settings, the systemd unit, the operator guide and the changelog. `SHA256SUMS` lists the checksums.
4. **Image:** the same two binaries go into one container image for both processor types, `ghcr.io/bishop-v/wayline:0.2.0`, also tagged `0.2` and, for a release without a suffix, `latest`.
5. **Publish:** a GitHub release named after the tag, with the notes, the two archives and `SHA256SUMS`. GitHub records where each archive and the image were built ([build provenance](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations)), so anyone can check them with `gh attestation verify`.

The image and the downloads hold the same binaries, so whichever way a server runs, version `0.2.0` is the same program.

GitHub makes a new container package private. After the first release publishes the image, its package settings on GitHub need its visibility set to public once, or nobody else can pull it.

Publishing is a public act, so it happens only when a maintainer pushes a tag. Pull requests and manual runs of the workflow build and check everything without publishing.

Signed releases (a signature made with a Wayline key rather than a GitHub record) come with server keys, as the [federation plan](federation.md#build-order) says.

## Updating a server

Every way of running the server updates the same way: choose the version, install it, restart. Before a release whose number changes in the middle (or the first number, from 1.0), read its **Upgrade steps**. Running `wayline check` with the new program and the current settings before restarting shows any setting it no longer accepts.

### Docker or Podman

[server/deploy/compose.yaml](../../server/deploy/compose.yaml) runs the published image. The version is `WAYLINE_VERSION` in the `.env` file beside it:

```sh
# in server/deploy: set WAYLINE_VERSION=0.2.0 in .env, then
docker compose pull
docker compose up -d
```

Going back is the same with the older version. Building from the repository is still possible with `compose.source.yaml`, which the operator guide describes.

### A plain Linux server

Download the archive for the machine's processor type and its checksum, check it, put the program in place and restart:

```sh
VERSION=0.2.0
ARCH=$(uname -m)   # x86_64 or aarch64
curl -fLO "https://github.com/Bishop-V/Wayline/releases/download/v$VERSION/wayline-$VERSION-$ARCH-linux.tar.gz"
curl -fLO "https://github.com/Bishop-V/Wayline/releases/download/v$VERSION/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
tar -xzf "wayline-$VERSION-$ARCH-linux.tar.gz"
"wayline-$VERSION-$ARCH-linux/wayline" check --config /etc/wayline/wayline.toml
sudo install "wayline-$VERSION-$ARCH-linux/wayline" /usr/local/bin/wayline
sudo systemctl restart wayline
```

Keeping the previous program (`/usr/local/bin/wayline.old`) makes going back a copy and a restart.

### NixOS

A host's flake pins a release by its tag, and the `services.wayline` module builds that version:

```nix
inputs.wayline.url = "github:Bishop-V/Wayline/v0.2.0";
```

Updating is changing the tag and rebuilding (`nixos-rebuild switch`). Going back is switching to the previous system generation (`nixos-rebuild switch --rollback`). The settings are checked with the new program while the system is built, so a setting it doesn't accept stops the build rather than the server.

The package builds from source on the host. A binary cache, so hosts download the program instead, can come later; it doesn't change how a host pins its version.

## Knowing a newer release exists

`wayline version --check` asks GitHub for the latest release and says whether it is newer than the program that's running. `wayline doctor` does the same and lists a newer release as a warning. Both send one request, with no information about the server beyond the program's version in its user agent. The running server never checks by itself, so a server that shouldn't reach GitHub never does. A fork that publishes its own releases gets its own: the address comes from `repository` in `server/Cargo.toml`.

## Database changes

The server applies its own database changes when it starts, so updating needs no separate migration command.

- **Accounts** (the one database the server writes) carry a schema version in SQLite's `user_version`. Each new version is a numbered list of statements in `wayline-accounts`. At start the server applies, in one transaction, every step the file hasn't had yet. Two copies starting at once wait for each other rather than both applying a step.
- **Going back:** a program refuses to open an accounts file made by a newer one, rather than writing to tables it doesn't know. A release whose changes can't be read by the previous version says so in its **Upgrade steps**, and the way back is the copy of the file taken before updating.
- **The place store and other data** are read-only and come from data releases, with their own schema version. A program refuses a store whose version it doesn't read, and keeps serving the one it has.
- **Changes only add** where they can (new tables and columns), so the previous release can still read the file.

## Wayline's own server

Wayline's live host runs NixOS, so it updates through the NixOS path above: its flake pins a release tag, and updating is changing the tag and rebuilding. The steps for that host are in [Moving a server](../migrations-old.md#the-wayline-server-from-releases).
