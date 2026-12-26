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

## Branches

`main` is where pull requests merge. Two more branches say what is ready to run, and move by themselves, so nobody commits to them.

| Branch | What it holds | When it moves |
| --- | --- | --- |
| `unstable` | The continuous release: the newest commit of `main` that passed every check, the NixOS virtual machine tests included | After each successful run of the [checks](../../.github/workflows/checks.yml) on `main`. Several merges close together can arrive as one move |
| `stable` | The newest full release | When a release is published ([stable.yml](../../.github/workflows/stable.yml)). Test releases and fixes to an older version don't move it |

They work like NixOS's own `nixos-unstable` and release branches: `unstable` gets changes first and may need a step on the server at any time, and `stable` changes only with a numbered release. The version tags stay, for hosts that pin one release.

The branches are for Nix hosts, which build from source, and for anyone building the program themselves. Downloads and container images come from releases only. The image tags `stable` and `latest` are both the newest full release, and there is no `unstable` image.

## The changelog

[server/CHANGELOG.md](../../server/CHANGELOG.md) lists what changed for people running a server, newest first, in the [Keep a Changelog](https://keepachangelog.com) form. A pull request that changes what an operator sees (a setting, an endpoint, a command, a migration) adds a line under **Unreleased** in the same pull request.

Each release's section has these headings, leaving out any with nothing under them:

- **Upgrade steps:** anything to do beyond installing the new version: settings to add or rename, a data release to fetch. Empty for most releases.

  Servers on `unstable` get a change before a release describes it, so the pull request that needs a step writes it under **Unreleased** itself, and starts it with the date, newest first: `- **2026-12-24:** …`. Someone updating does the ones dated since their last update.
- **Added**, **Changed**, **Fixed**, **Removed**, **Security**.
- **API:** additions to `v1`, or a new API version.

The release's page on GitHub shows that section as it is.

## Making a release

1. On a branch, run `cargo xtask release 0.2.0` in `server/`. It checks that the version is newer than the current one, sets it in `server/Cargo.toml` and `Cargo.lock`, and turns **Unreleased** in the changelog into a dated `0.2.0` section with an empty **Unreleased** above it. It refuses when **Unreleased** has nothing in it.
2. Open a pull request with that change, called `Release wayline 0.2.0`. Its checks are the usual ones, plus a full dry run of the release workflow, which builds every download and the image without publishing anything.
3. Merge it when the version should go out. **Merging publishes the release.** Once the [checks](../../.github/workflows/checks.yml) pass on the merged commit, they tag it `v0.2.0` and start the release workflow. Nobody pushes a tag by hand.

Only a commit that changes the version in `server/Cargo.toml` is tagged, so other merges never make a release. If a check fails on the release's commit, nothing is tagged: re-run its failed jobs, or fix the problem and release the next version.

The release workflow is [.github/workflows/release.yml](../../.github/workflows/release.yml):

1. **Check:** the tag must match the version in `server/Cargo.toml`, and the changelog must have a section for it, which becomes the release notes. The notes end with short install and update steps for that version.
2. **Build:** the program is built as a static Linux binary on an x86-64 machine and on an ARM machine, from the same `Dockerfile` the container check uses, and each is run once to check that it starts.
3. **Package:** each binary goes in `wayline-0.2.0-x86_64-linux.tar.gz` or `wayline-0.2.0-aarch64-linux.tar.gz` with the licence, the example settings, the systemd unit, the operator guide and the changelog. `SHA256SUMS` lists the checksums.
4. **Image:** the same two binaries go into one container image for both processor types, `ghcr.io/bishop-v/wayline:0.2.0`, also tagged `0.2` for a release without a suffix, and `latest` and `stable` when no higher version is out.
5. **Publish:** a GitHub release named after the tag, with the notes, the two archives and `SHA256SUMS`. GitHub records where each archive and the image were built ([build provenance](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations)), so anyone can check them with `gh attestation verify`.

The `stable` branch then moves to the tag. If the release workflow fails, re-run its failed jobs. If only the branch didn't move, start the **Stable branch** workflow by hand from the Actions page.

The image and the downloads hold the same binaries, so whichever way a server runs, version `0.2.0` is the same program.

GitHub makes a new container package private. After the first release publishes the image, its package settings on GitHub need its visibility set to public once, or nobody else can pull it.

Publishing is a public act, so it happens only when a maintainer merges a release pull request. Pull requests, and manual runs of the workflow on a branch, build and check everything without publishing. A manual run on a version tag publishes that version.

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

A host's flake follows a [branch](#branches), and the `services.wayline` module builds the version it points at:

```nix
inputs.wayline.url = "github:Bishop-V/Wayline/stable";   # or /unstable
```

To update, read the **Upgrade steps** ([on `stable`](https://github.com/Bishop-V/Wayline/blob/stable/server/CHANGELOG.md), [on `unstable`](https://github.com/Bishop-V/Wayline/blob/unstable/server/CHANGELOG.md)), then:

```sh
nix flake update wayline      # prints the commits it moves from and to
sudo nixos-rebuild switch
```

`flake.lock` holds the exact commit, so nothing changes between updates. Going back is switching to the previous system generation (`sudo nixos-rebuild switch --rollback`) and putting the old `flake.lock` back, so the next rebuild doesn't bring the newer version in again.

To stay on one release instead, name its tag (`github:Bishop-V/Wayline/v0.5.0`), and change the tag to update. Moving from `unstable` to `stable` can mean an older version, so wait for the next release if the accounts database has changed since the last one ([database changes](#database-changes)). The settings are checked with the new program while the system is built, so a setting it doesn't accept stops the build rather than the server.

The package builds from source on the host, unless the host uses the cache below.

#### Downloading builds instead of compiling them

The [Nix binary cache workflow](../../.github/workflows/nix-cache.yml) builds Wayline's packages for x86-64 and ARM on each commit of `main`, and pushes them to <https://wayline.cachix.org>. It starts alongside the checks, so a build is usually there by the time `unstable` moves. When it isn't, the host compiles as before. The cache doesn't change which version a host follows.

To use it, add this to the host's configuration:

```nix
nix.settings = {
  substituters = [ "https://wayline.cachix.org" ];
  trusted-public-keys = [ "wayline.cachix.org-1:JpLKhA4draPL3CwTkWc++67hg8c0LRZGD0ikan8Htz4=" ];
};
```

The host then runs whatever that cache serves under its key. Nix reads these settings from the running system, so run `sudo nixos-rebuild switch` once to apply them before updating Wayline. A host that another machine builds for needs them on that machine.

The cache holds `wayline`, `wayline-web`, and the web app for each basemap in `config/basemaps`, so `wayline-web.override { basemap = "north-america"; }` is downloaded too. It holds only builds made with Wayline's own `flake.lock`:

- A flake that makes Wayline's nixpkgs follow its own (`inputs.wayline.inputs.nixpkgs.follows = "nixpkgs"`) asks for different builds, won't find them and compiles everything.
- A package changed any other way is a different build too, which the host compiles.

The cache has a size limit and drops its oldest builds, so going to an old version may compile it.

##### A cache for a fork

The workflow does nothing in a fork until the fork has a cache of its own:

1. Create a public cache on [Cachix](https://www.cachix.org), with Cachix managing the signing key, and an auth token that can write to it.
2. In the fork's repository settings, add the token as an Actions secret named `CACHIX_AUTH_TOKEN`.
3. Set `CACHE` in `.github/workflows/nix-cache.yml` to the cache's name.
4. Run **Nix binary cache** from the **Actions** tab, on `main`. Later commits of `main` run it by themselves.
5. On the hosts, point the flake input at the fork, and use the cache's address and public key in place of the ones above.

## Knowing a newer release exists

`wayline version --check` asks GitHub for the latest release and says whether it is newer than the program that's running. `wayline doctor` does the same and lists a newer release as a warning. Both send one request, with no information about the server beyond the program's version in its user agent. The running server never checks by itself, so a server that shouldn't reach GitHub never does. A fork that publishes its own releases gets its own: the address comes from `repository` in `server/Cargo.toml`.

## Database changes

The server applies its own database changes when it starts, so updating needs no separate migration command.

- **Accounts** (the one database the server writes) carry a schema version in SQLite's `user_version`. Each new version is a numbered list of statements in `wayline-accounts`. At start the server applies, in one transaction, every step the file hasn't had yet. Two copies starting at once wait for each other rather than both applying a step.
- **Going back:** a program refuses to open an accounts file made by a newer one, rather than writing to tables it doesn't know. A release whose changes can't be read by the previous version says so in its **Upgrade steps**, and the way back is the copy of the file taken before updating.
- **The place store and other data** are read-only and come from data releases, with their own schema version. A program refuses a store whose version it doesn't read, and keeps serving the one it has.
- **Changes only add** where they can (new tables and columns), so the previous release can still read the file.

## Wayline's own server

Wayline's live host runs NixOS, so it updates through the NixOS path above. It follows `unstable`, so changes run there before they are in a release. The first steps for that host are in [Moving a server](../migrations-old.md#the-wayline-server-from-releases).
