# Running a Wayline server

This guide is for anyone who wants to run their own Wayline server: for a city, a region, or a small place like a campus. Wayline apps can use many servers at once, so a server only needs data for its own area. [docs/backend/federation.md](../docs/backend/federation.md) explains how the servers fit together.

Everything is one program, `wayline`. It writes its settings, builds the map data, serves the API and the web app, and says what to fix before going public. A server needs no Node, npm or git.

## The short path

1. **Install `wayline`** as a container, a release download or a Nix package: see [With containers](#with-containers), [Without containers](#without-containers) or [On NixOS](#on-nixos).
2. **`wayline init`** writes `wayline.toml`. It asks for the server's id (your domain), name, operator, contact, kind and area, then for the data folder, the OpenStreetMap extract (a local `.osm.pbf` file or an `https://` address, such as a regional extract from a download site) and the built web app's folder. Given something to build from, it switches the `search` and `places` modules on.
3. **`wayline data sync`** builds the search index, place store and map files from the extract into a new release in the data folder, then points `current` at it in one step. Run it again whenever you want newer data; it rebuilds only what changed. `--force` rebuilds everything.
4. **`wayline serve`** starts the server: the API, and the web app when `[web] root` is set ([Serving the web app too](#serving-the-web-app-too)). A later `wayline data sync` asks the running server to load the new data, without a restart.
5. **`wayline doctor`** lists what to fix before going public ([Before going public](#before-going-public)).
6. **Put an HTTPS proxy in front.** [deploy/Caddyfile](deploy/Caddyfile) is all Caddy needs.

Street routing and accounts need a little more: see [Routing](#routing) and [Accounts](#accounts).

| Command | What it does |
| --- | --- |
| `wayline init` | Writes a short `wayline.toml`, asking for anything not given as an option |
| `wayline check` | Checks the settings file and stops |
| `wayline data sync` | Builds the map data from the `[data]` settings (or downloads a pre-built release when `data.release_url` is set) into a new release and points `current` at it |
| `wayline data export` | Verifies a finished release folder and packs it for publishing (`--flat` for release asset hosts), writing `release.json` last |
| `wayline doctor` | Checks the settings, the data folder, the data source and age, the tools local sync needs and the running server, and lists what to fix before going public |
| `wayline serve` | Starts the server. This is what `wayline` does with no command |
| `wayline spec` | Prints the API's OpenAPI description |
| `wayline version` | Prints the program's version and the API version it serves. With `--check`, also says whether a newer release is out |

Releases are numbered like `0.2.0`, and [CHANGELOG.md](CHANGELOG.md) says what each one changed and what to do when updating to it. [docs/backend/releases.md](../docs/backend/releases.md) explains the numbers and how releases are made.

Every command takes `--config PATH` (or `WAYLINE_CONFIG`). Without it, `./wayline.toml` is used if it exists, and otherwise every setting is at its default. All settings, with their meanings, are in [config/wayline.example.toml](config/wayline.example.toml).

## Before you start

- A machine that stays on, with ports 80 and 443 reachable from the internet.
- A domain name pointing at it, like `maps.example.org`. That domain is also the server's id, so choose one you plan to keep.
- The area your server covers, as a box of west, south, east and north in degrees.

## With containers

This needs Docker with Compose, or Podman with `podman compose`. [deploy/compose.yaml](deploy/compose.yaml) runs the released image, `ghcr.io/bishop-v/wayline`, with Caddy in front, and Caddy gets and renews the HTTPS certificate by itself.

```sh
mkdir -p wayline/settings && cd wayline
curl -fsSLO https://raw.githubusercontent.com/Bishop-V/Wayline/main/server/deploy/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Bishop-V/Wayline/main/server/deploy/Caddyfile
printf 'WAYLINE_DOMAIN=maps.example.org\nWAYLINE_VERSION=0.2.0\n' > .env
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" wayline init
docker compose run --rm --no-deps wayline data sync
docker compose up -d
docker compose exec wayline wayline doctor
```

`wayline init` asks for the server's id (use the domain), its name, who runs it, how to reach them, its kind and its area, then asks where to store data and which map extract to use. It can also ask for the built web app folder and the path it should use. `--data-folder`, `--extract`, `--web-root` and `--web-base-path` can provide these answers without prompts; `--extract` accepts a local `.osm.pbf` path or an `https://` address. A container sees only what is mounted into it, so give an `https://` address, or mount the file. The command writes `settings/wayline.toml`, including the `[data]` and optional `[web]` settings. `.env` holds the domain and the release to run. Without `WAYLINE_VERSION` the newest release is used, which makes updates happen whenever the image is pulled, so naming a release is better.

The map data is kept in the `data` volume, at `/var/lib/wayline`, so keep the data folder under it. To build newer data, and have the running server load it:

```sh
docker compose exec wayline wayline data sync --no-reload
docker compose kill -s HUP wayline
```

The image has `osmium`, so `[data] areas` works in a container too: joining several areas, or cutting out a city. To [change the area](#change-the-area), run the command as the user who ran `init`, since the settings file is theirs, then sync and restart. `set` takes the whole list. A server built from an extract has no areas yet, so there `add` would leave only the one you add.

```sh
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" wayline data areas set alberta "british columbia"
docker compose exec wayline wayline data sync --no-reload
docker compose restart
```

Keep `listen` at its default, `127.0.0.1:8100`, with this compose file: Caddy and the container's health check both reach the server there.

To build the image from the source instead, clone the repository and add [deploy/compose.source.yaml](deploy/compose.source.yaml): `docker compose -f compose.yaml -f compose.source.yaml up -d --build` from `server/deploy`.

## Without containers

Each release has a single-file program for x86-64 and ARM Linux, with no other dependencies, and a `SHA256SUMS` file to check it against. Pick the release from the [releases page](https://github.com/Bishop-V/Wayline/releases) and your processor type (`uname -m` says `x86_64` or `aarch64`):

```sh
version=0.2.0 arch=$(uname -m)
base=https://github.com/Bishop-V/Wayline/releases/download/v$version
curl -fsSLO "$base/wayline-$version-$arch-linux.tar.gz"
curl -fsSLO "$base/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
tar -xzf "wayline-$version-$arch-linux.tar.gz"
cd "wayline-$version-$arch-linux"
```

The folder also holds the example settings, the systemd unit, the changelog and this guide. `gh attestation verify wayline-$version-$arch-linux.tar.gz --repo Bishop-V/Wayline` shows that GitHub built the file from this repository.

To build the program from the source instead, use [Rust](https://rustup.rs): `cargo build --release --locked --bin wayline` in a clone's `server` folder, then install `target/release/wayline`. For a file that runs on any Linux machine of the same processor type, build with `rustup target add x86_64-unknown-linux-musl` and `--target x86_64-unknown-linux-musl` (use `aarch64` for ARM).

Then write the settings, check them, and run the server under systemd with [deploy/wayline.service](deploy/wayline.service):

```sh
sudo mkdir -p /etc/wayline
sudo ./wayline init --output /etc/wayline/wayline.toml
sudo ./wayline update --to "$version" --no-restart
sudo ln -sf /opt/wayline/current/wayline /usr/local/bin/wayline
sudo wayline data sync
sudo cp wayline.service /etc/systemd/system/
sudo systemctl enable --now wayline
wayline doctor
```

`wayline update` installs the release, checked against its `SHA256SUMS`, into `/opt/wayline/releases/<version>/` and points `/opt/wayline/current` at it; the unit runs `/opt/wayline/current/wayline`, and every later update goes the same way (see [Updating](#updating)). To have it install the web app too, set `web` under `[update]` to the basemap the app is built for and serve it from there:

```toml
[update]
web = "north-america"   # installs wayline-web-<version>-north-america.tar.gz with each release

[web]
root = "/opt/wayline/current/web"
```

Commands read `/etc/wayline/wayline.toml` when no `--config` is given and there is no `wayline.toml` in the current folder.

Put Caddy in front for HTTPS. [deploy/Caddyfile](deploy/Caddyfile) is all it needs, with `WAYLINE_DOMAIN` set or the domain written in its place.

## On NixOS

The repository is a Nix flake with the `wayline` package and a `services.wayline` module, which writes the settings, checks them when the system is built, runs the server with the same lockdown as `deploy/wayline.service`, and can put Caddy in front. In your system's `flake.nix`:

```nix
{
  inputs.wayline.url = "github:Bishop-V/Wayline/stable";

  outputs = { nixpkgs, wayline, ... }: {
    nixosConfigurations.maps = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        wayline.nixosModules.default
        { nixpkgs.overlays = [ wayline.overlays.default ]; }
      ];
    };
  };
}
```

`stable` is the newest release. Use `unstable` for the continuous release, which gets each change once it has passed every check, or a tag such as `v0.5.0` to stay on one release ([the branches](../docs/backend/releases.md#branches)).

Then in `configuration.nix`:

```nix
services.wayline = {
  enable = true;
  settings.server.identity = {
    id = "maps.example.org";
    name = "Example Maps";
    operator = "Example";
    contact = "maps@example.org";
    coverage = [ [ [ -1.5 50.2 ] [ -1.2 50.2 ] [ -1.2 50.5 ] [ -1.5 50.5 ] [ -1.5 50.2 ] ] ];
  };
  roles = [ "search" ];               # the modules this host runs
  caddy.virtualHost = "maps.example.org";
};
```

`settings` takes every key of [config/wayline.example.toml](config/wayline.example.toml), written as Nix. A wrong key or value stops `nixos-rebuild` with the same message `wayline check` gives. The service can write only to `/var/lib/wayline`, its working folder, so keep the accounts database there; `readWritePaths` opens other folders. Other options: `logLevel`, `memoryMax`, `openFirewall` (off; leave it off when Caddy runs on the host) and `package`. Without the overlay, set `services.wayline.package = wayline.packages.x86_64-linux.wayline`.

After `nixos-rebuild switch`, `wayline doctor --config /etc/wayline/wayline.toml` lists what to fix before going public.

Nix installs the program, the web app and `/etc/wayline/wayline.toml`, so a new version comes with the flake, as under [Updating](#updating). `tools` (`pmtiles` by default) are on the PATH for `wayline data sync`, which builds new map, routing and transit data with no change to the configuration.

To build only the program: `nix build github:Bishop-V/Wayline#wayline`.

A host can [download these builds instead of compiling them](../docs/backend/releases.md#downloading-builds-instead-of-compiling-them).

### Updating a server by itself, from the machine that deploys it

A machine that holds the server's NixOS configuration and switches it over SSH can keep it up to date. It is off unless you turn it on, and it doesn't run Wayline itself. Name a branch in the flake's input, `inputs.wayline.url = "github:Bishop-V/Wayline/unstable";` (or `/stable`), commit, and on the deploying machine import `wayline.nixosModules.default` and add:

```nix
services.wayline.follow = {
  enable = true;
  flake = "/home/ops/config"; # the server's system flake on this machine, a git repository
  configuration = "maps"; # its name under nixosConfigurations
  input = "wayline"; # the Wayline input's name, if it isn't this
  host = "root@maps.example.org"; # where ssh reaches the server
  user = "ops"; # who owns that folder and has the SSH key
};
```

Switch the deploying machine once. Then, every hour (`dates`), the `wayline-follow` service there asks what the newest commit of the branch is and stops if the server already has it. If not, it builds the server's system from the **last commit** of the flake with the Wayline input overridden, copies it to the server and starts `wayline-apply` there. That runs on the server as its own unit, so it finishes even if the connection drops or the deploying machine goes to sleep. It copies the accounts database, switches, runs `wayline data sync` when there is a data release, and asks `/readyz`. Only a version that passes becomes the system the server boots. A run missed while the deploying machine was off happens when it is back.

**Access it needs.** `user` must reach `host` with `ssh` with nobody typing anything: a key without a passphrase (name it in `~/.ssh/config`), and the server's host key already in `known_hosts`. The account on the server has to be `root`: it copies unsigned system builds into the store and activates them, which amounts to full control of the server however it is set up, so a `sudo` rule would not narrow it. NixOS already allows root to log in with a key and never with a password, so no server setting needs loosening. Use a key for this alone and limit where it works from:

```nix
users.users.root.openssh.authorizedKeys.keys = [
  ''restrict,from="203.0.113.7" ssh-ed25519 AAAA... wayline-follow''
];
```

The deploying user needs no special rights on its own machine.

**When it fails** the server goes back to the system from before, with the data release from before, and doesn't try that build again until a newer one arrives (to retry, delete `/var/lib/wayline-follow/failed` on the server). On the deploying machine `systemctl --failed` lists `wayline-follow`; `journalctl -u wayline-follow` there and `journalctl -u wayline-follow-apply` on the server say what happened.

What to know before turning it on:

- **Commit what you switch by hand.** A run builds the last commit, so it replaces anything on the server that was switched from uncommitted edits. It also applies every committed change, not only Wayline's.
- **Your `flake.lock` stays old.** A switch by hand with it takes the server back a version. An accounts database that a newer version upgraded then stops the older server from starting. Run `nix flake update wayline` before switching by hand. The next run brings the newest version again either way.
- **Nothing reads the Upgrade steps for you.** A version that needs a settings change fails and is rolled back until you commit the change.
- **A rollback can't undo everything.** The accounts database upgrades itself when a new version first starts. If it did, the rollback restores the copy from just before the switch (`/var/lib/wayline-follow/accounts.db.before` on the server), and changes made since are lost. Keep `data.keep_releases` at 2 or more, or there is no earlier data to go back to.
- **A new version can serve old data for a while.** The sync runs after the switch and can take hours when a stage changed.
- **The deploying machine builds the server's system**, so it must be able to build for the server's architecture.

## Updating

Read the release's section in [CHANGELOG.md](CHANGELOG.md) first. Anything under **Upgrade steps** has to be done when updating to it; otherwise the steps are:

- **Containers:** change `WAYLINE_VERSION` in `.env`, then `docker compose pull && docker compose up -d`. To go back, set the old version and run the same commands.
- **Without containers:** `sudo wayline update`. It downloads the latest release (and the web app for `update.web`), checks both against the release's `SHA256SUMS` and the checksums GitHub records, makes sure the new program accepts the settings, points `/opt/wayline/current` at it and restarts `update.service` (`wayline`). If the server isn't ready within three minutes, it puts the last release back and restarts that. `sudo wayline update --to 0.3.0` installs or goes back to a given version, `wayline update --check` only says whether a newer release is out, and `--no-restart` leaves the restart to you. The last `update.keep` releases (3) stay installed.
- **NixOS:** `nix flake update wayline`, then `sudo nixos-rebuild switch`. On `unstable`, the steps to read first are under **Unreleased**, each with its date. A host that pins a tag changes the tag first. `sudo nixos-rebuild switch --rollback` goes back; put the old `flake.lock` back too. `wayline update` changes nothing on a program Nix installed, and says this.

The server updates its own database files when it starts, and refuses to start with a file made by a newer release, so going back after a release that changed a database needs a copy of the file from before. The changelog says when that is the case.

`wayline version --check` and `wayline doctor` say when a newer release is out. The server never checks by itself.

## Updating map data

After `wayline data sync` publishes a release, it reloads the running server itself with `systemctl reload` of `update.service` (`wayline`), unless given `--no-reload`; elsewhere, `kill -HUP` on the process does the same. Published release files are made readable for the server user automatically, and the server loads the new search index, place store and map files without restarting or dropping requests. A module that can't open its new data keeps using its current data and logs the error.

### Building data on another machine

To keep the serving host free of heavy map builds, build the release elsewhere and publish it with `wayline data export`:

```sh
wayline data export --release /path/to/data/current --output ./dist-release
```

Add `--flat` when uploading to a host without nested paths (such as GitHub Releases), which records each file's flat `asset` name in `release.json`. Upload every data file first and `release.json` last so a half-uploaded release never looks complete.

On the serving host, set `release_url` under `[data]` instead of `areas`, `extract` or `extract_url`:

```toml
[data]
folder = "/var/lib/wayline/data"
release_url = "https://releases.example.org/wayline-data/latest"
```

`wayline data sync` then downloads only files whose SHA-256 changed, resumes interrupted downloads, checks free disk space first, verifies every file's size and hash, and swaps `current` in one step. Any failure leaves the previous release serving and records the error in `last-sync.json`, which `wayline doctor` reports along with the release's source and age. No build tools (`osmium`, `pmtiles`) are needed on the serving host.

## Change the area

A new server can name them in `wayline init`, or with `--areas "alberta,british columbia"`. `[data] areas` names what the server covers, anywhere in North America: any Canadian province or territory or US state, Mexico, Greenland and the countries of Central America and the Caribbean that have downloads, and the larger Canadian cities. [`areas.toml`](crates/wayline-kit/areas.toml) lists them.

With containers, use the commands under [With containers](#with-containers) for steps 2 and 5.

1. Install `osmium` (the `osmium-tool` package). On NixOS the module and the container image bring it.
2. Choose the areas:

   ```sh
   wayline data areas set alberta "british columbia"
   ```

   `add` and `remove` change the list, and `list` shows every name, with `*` beside the ones built (`--sizes` asks how big the downloads are, `--json` is for other programs). Commas work too: `set alberta, toronto`. The command changes only the areas in `wayline.toml`, taking out `data.extract` and `data.extract_url`, and says what it will download. Editing the file does the same:

   ```toml
   [data]
   areas = ["alberta", "british columbia"]
   ```

   On NixOS the command can't change the settings, so it prints the line for your configuration, such as `services.wayline.settings.data.areas = [ "alberta" "british columbia" ];`. Set it and rebuild.
3. If `server.identity.coverage` is set, remove it, so the coverage follows the areas.
4. Run `wayline check`. An unknown name stops here, with the closest names.
5. Run `wayline data sync`. It says how big the downloads are and stops if the disk lacks room. The server keeps serving the old release until the new one is ready, then sync restarts it, because it reads its coverage when it starts. If sync can't restart it, run `systemctl restart wayline`.

Changing the list and syncing again is the whole switch, in either direction.

- **Borders.** Places and roads that two downloads share appear once, and roads connect across the border.
- **Cities** are cut out of their province by the boundary OpenStreetMap gives them. The whole province is still downloaded, and cutting needs about 3.5 GB of memory. Joining provinces needs little.
- **Routing and transit** are built from the same joined data, unless `data.routing.source` or `data.transit.source` names another. Transit timetables stay under `[data.transit.feeds]`.
- **The basemap**, if `[data.basemap]` has no `boundaries` or `bbox`, is cut to the areas. If it has either, change it too.
- **The web app's own settings** (`config/region.json`) are built into the app and don't follow the areas.

## Before going public

`wayline doctor` lists each problem and warning. Fix every problem, and every warning you can:

- **The id** must be your domain. The default, `wayline.test`, is for testing only.
- **Who runs it and how to reach them**, so people know whose server answered.
- **The area**, so apps only ask your server about places it knows. An overlay must set it.
- **A privacy policy**, linked in `privacy_policy_url`.
- **Metrics** stay on a private address. They are never passed on by Caddy.
- **Module areas**: a module with its own `coverage` is listed. It's a warning only when that area reaches outside the server's.
- **The basemap's box**: `data.basemap.bbox`, when a downloaded basemap is cut to it, holds the whole area the server covers.
- **The data release**, when `data.folder/current` exists, has a readable `release.json`.
- **Configured module paths** for `modules.search.index` and `modules.places.store` exist.
- **The web app**, when `web.root` is set, has an `index.html` in that folder.
- **The running server** on `server.listen` answers as this id, and its `/readyz` says every module is ready; a module that isn't, such as routing with Valhalla down, is listed with its reason.

Once the server is public, `curl https://maps.example.org/.well-known/wayline-server` shows what apps see.

## Serving the web app too

`wayline serve` can serve the built Wayline web app on the same port as the API, so a host runs only `wayline` behind Caddy. Never build the app on the server: take `wayline-web-<version>-<basemap>.tar.gz` from the release, use the flake's `wayline-web` package (`services.wayline.webApp` on NixOS), or build it where you build releases with `WAYLINE_DATA=server WAYLINE_BASEMAP=<basemap> npm run build`, which writes `dist/` with no map files. Unpack or copy it to the server and name it in the settings:

```toml
[web]
root = "/var/lib/wayline/web"
base_path = "/"    # or "/maps/" to serve it under a path
```

Under a base path such as `/maps/`, the API, `/.well-known/` and the health checks answer at `/maps/api/...` as well as at `/api/...`, since the web app asks for them beside its page; a proxy in front passes the whole path through unchanged. The server checks at start that the folder has `index.html`. With a `[data]` folder set, map files that `wayline data sync` builds for the web app (in `current/site/`, such as `maps/main-roads.pmtiles` and the basemap at `maps/basemap/<archive>`, when `[data.basemap]` names the same `archive` as the basemap the app was built with) are served first, so a new release reaches visitors without a restart. `[data.basemap] source` can be a local `.pmtiles` file, which is hard-linked or copied directly when it already covers or fits the configured area and zoom without running `pmtiles extract`. Set `[data.main_roads] source` when `maps/main-roads.pmtiles` should come from a wider-area `.osm.pbf` extract or pre-built `.pmtiles` archive instead of `data.extract`, so a plain `wayline data sync` with no skipped stages rebuilds everything.

Every map file the web app reads comes from `wayline data sync`, and it searches, browses and opens places through the server's `search` and `places` modules, so both need to be on. Photos come through the `places` module and overviews from Wikipedia, as each place is opened. `fallback` names folders the server tries after the release and the app, for files an older build of the app made; a server that serves its own data needs none. The server won't start if one isn't a folder:

```toml
[web]
root = "/var/lib/wayline/web"
fallback = ["/var/lib/wayline/old-web"]   # optional
```

The API, `/healthz`, `/readyz` and `/.well-known/` keep their paths. Map archives (`.pmtiles`) answer range requests and aren't compressed, files with a content hash in their name (everything under `assets/`, and the versioned map archive) are cached for a year, and pages and files with fixed names are checked again on each visit. A link into the app with no file, like `/place/...`, gets `index.html`; a missing file gets 404.

The web app also calls routes this server doesn't answer yet: MOTIS's address search and street routes (`/api/v1/*`, `/api/v6/*`) and Valhalla (`/api/valhalla/*`). Where those run, keep Caddy's blocks for them in front of `reverse_proxy 127.0.0.1:8100`, as in the repository's [config/Caddyfile](../config/Caddyfile).

## Areas to keep on a device

People can download areas of your map and use them without a connection. Name the areas in the settings and switch on the `packs` module:

```toml
[data.packs.berlin]
name = "Berlin"
areas = ["osm:relation:62422"]

[modules.packs]
enabled = true
folder = "/var/lib/wayline/data/current/packs"
```

`areas` takes the OpenStreetMap ids of administrative areas in your extract: open the city's boundary on openstreetmap.org and copy the number from its address. Give a `bbox` instead for anything else. Then run `wayline data sync`, which cuts each area's map out of the basemap (it needs `[data.basemap]` and the `pmtiles` program) and its places out of the place store, and restart the server once for the new module. **Offline maps** then shows in the web app's menu.

Keep an area's id, the name after `data.packs.`, when its data changes: people who have it are offered the update, and download only what changed. A city's map is tens to hundreds of megabytes; `max_zoom` makes it smaller. `GET /api/wayline/v1/packs` lists the areas with their sizes. The files are part of the data release, so leave room for them.

## Routing

Street routes and travel time areas come from [Valhalla](https://github.com/valhalla/valhalla), which runs as its own service beside `wayline`. Build its graph for your area, run it (the Docker image is the simplest way), and point the routing module at it:

```toml
[modules.routing]
enabled = true
valhalla_url = "http://127.0.0.1:8002"
```

`/readyz` and `wayline doctor` say when Valhalla can't be reached; the rest of the server keeps working.

`wayline data sync` can build Valhalla's graph too, with Valhalla's own programs from `PATH`, and keep it with the rest of the data:

```toml
[data.routing]
enabled = true                # valhalla_service then runs with <data.folder>/current/routing/valhalla.json

[data.transit]
enabled = true                # MOTIS then runs as `motis server` inside <data.folder>/current/transit
motis = "/srv/motis/motis"

[data.transit.feeds]
city-bus = "https://transit.example.org/gtfs.zip"

[data]
restart = ["wayline-routing", "wayline-transit"]   # the services sync restarts after a new release
```

The graph and MOTIS's walks are built from `data.extract`. For routes that reach further than the extract, give either stage a wider extract of its own as `source` (a `.osm.pbf` file or `https://` address). A graph for a continent takes hours to build, so a graph that's already built (for example by Valhalla's Docker image) can be served as it is: set `data.routing.graph` to the full path of its tile extract (`.tar`) or tile folder. Sync then only writes Valhalla's settings for it, and reruns when the graph's file changes. The file must be readable by every user and outside `/home` and `/root`, because the NixOS service reads it as a user of its own.

On NixOS, `routing.enable` and `transit.enable` (with `transit.motis`, the path of the `motis` program, which nixpkgs doesn't package) run those services, switch the stages on and fill in `restart`. They start once a sync has built the data.

## Transit

Transit trips and departure boards come from [MOTIS](https://github.com/motis-project/motis), which also runs as its own service beside `wayline`:

```toml
[modules.transit]
enabled = true
motis_url = "http://127.0.0.1:8097"
mode = "local"                # "hybrid" also asks Transitous for trips MOTIS can't plan
```

[Transit](../docs/transit.md) explains the modes and what Transitous asks of servers that use it.

## Accounts

The accounts module keeps usernames, passwords and OpenStreetMap sign-ins in one SQLite file:

```toml
[modules.accounts]
enabled = true
database = "/var/lib/wayline/accounts.db"
osm_client_id = ""          # your OpenStreetMap app, for OpenStreetMap sign-in
cookie_path = "/"           # the public path the site is served under, such as "/wayline/"
```

[Register your own OpenStreetMap app](#register-your-apps) for `osm_client_id`. Set `cookie_path` to the path your site is served under, so the sign-in cookie isn't sent to the rest of the domain. `wayline doctor` warns when it doesn't match `[web] base_path`. A server moving from the older Node accounts service keeps the same file: see [moving a server](../docs/migration.md#accounts-in-the-rust-server).

## Register your apps

Two services let people sign in with their own account there: OpenStreetMap, to edit the map, and Wikimedia, to upload photos to Wikimedia Commons. Each asks every site to register itself as an app, once, and gives it a client ID. A client ID is not a secret. Without them the rest of the server works as usual.

Put each ID in the server's settings, as below, and restart it. When `wayline` serves the web app (`[web] root`), it gives the app the same IDs, so the ready-made app from a release works on your site.

If something else serves the web app's files, such as Caddy, build the app with your IDs instead: `VITE_OSM_CLIENT_ID=<ID> VITE_WIKIMEDIA_CLIENT_ID=<ID>` in front of the build command in [Serving the web app too](#serving-the-web-app-too). An ID in the server's settings wins over one the app was built with.

Below, `https://maps.example.org/` stands for your site's address. A site served under a path includes it, such as `https://example.org/maps/`.

### OpenStreetMap

It takes a minute and nobody has to approve it.

1. Sign in to [openstreetmap.org](https://www.openstreetmap.org) and open your account's settings, then **OAuth 2 applications**, then **Register new application**.
2. Give it your site's name.
3. **Redirect URIs:** `https://maps.example.org/osm-login.html`.
4. Leave **Confidential application** unticked.
5. **Permissions:** Read user preferences, Modify the map and Modify notes (`read_prefs write_api write_notes`).
6. Register it, and put the client ID in the settings. The accounts module has to be on:

   ```toml
   [modules.accounts]
   enabled = true
   osm_client_id = "<OpenStreetMap ID>"
   ```

### Wikimedia

This one is optional. Without it, **Add photo** opens Wikimedia Commons' own upload page with the place's details filled in. That is how every server starts, and nothing is broken. With it, people upload without leaving your site.

1. Sign in to [meta.wikimedia.org](https://meta.wikimedia.org) and open **Special:OAuthConsumerRegistration/propose/oauth2**.
2. Give it your site's name, and say in the description that people upload their own photos of places to Commons with their own account, and that your site's server finishes the sign-in.
3. **OAuth "callback" URL:** `https://maps.example.org/`, with the slash at the end. It must match exactly.
4. Untick **Client is confidential**, and tick only **Authorization code** as the grant type.
5. **Applicable project:** `commonswiki`.
6. Ask for **Basic rights**, **Upload new files** and **Edit existing pages**. The last one adds the caption and what the photo shows.
7. Submit it, and put the client ID in the settings. Wayline has no use for the secret that comes with it.

   ```toml
   [modules.context]
   enabled = true
   wikimedia_client_id = "<Wikimedia ID>"
   ```

Wikimedia's volunteers review apps that upload files, which can take days or longer. Until they approve yours, only the account that registered it can sign in. Their [guidelines](https://meta.wikimedia.org/wiki/OAuth_app_guidelines) turn down apps that run only in the browser, which is why the sign-in goes through your server and why the description should say so. They may still say no; the Commons upload page keeps working. [Place photos](../docs/commons-photos.md) has the details of each field.

`wayline doctor` says which of the two ways photos are added.

## Kinds of server

- **region** answers everything for its area: the map, search, places and routing, as its modules allow.
- **overlay** adds to the map inside a small area, like a campus's indoor floors, and leaves the base map and street routing to a region server. An overlay must state its area.

Modules are switched on in the settings file, one `[modules.<name>]` section each. A module can also state its own `coverage` when it answers for less than the whole server, such as transit for one city inside a larger region. The web app reads the area for places, and only asks the server for the details, photos and reviews of places inside it.

## Logs and health

- `WAYLINE_LOG` sets the log level (default `info`). Logs are one JSON object per line and never hold a visitor's address or a searched place.
- `GET /healthz` answers while the server runs, and `GET /readyz` says whether every module is ready.
- Metrics for Prometheus are at `GET /metrics` on the metrics address (default `127.0.0.1:8101`).
