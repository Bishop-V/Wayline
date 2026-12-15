# Running on many small servers

How Wayline can spread across several small servers instead of needing one big one, and what that changes in the plan. Read [the finished system](design.md) first: this page builds on its modules, engine traits and data releases.

## Contents

- [In short](#in-short)
- [What "decentralised" can mean here](#what-decentralised-can-mean-here)
- [Why it fits the plan already](#why-it-fits-the-plan-already)
- [The recommended layout](#the-recommended-layout)
- [Wayline's hosts today](#waylines-hosts-today)
- [Splitting by role](#splitting-by-role)
- [Splitting by area](#splitting-by-area)
- [The front door](#the-front-door)
- [Data releases on many hosts](#data-releases-on-many-hosts)
- [Accounts: the one thing that writes](#accounts-the-one-thing-that-writes)
- [Limits that must stay global](#limits-that-must-stay-global)
- [The private network and deployment](#the-private-network-and-deployment)
- [What this changes in the port plan](#what-this-changes-in-the-port-plan)
- [Options weighed](#options-weighed)
- [Federation with other operators, much later](#federation-with-other-operators-much-later)

## In short

- **One operator, many small hosts** is the setup to build for now: a few machines on a private network, deployed together from this repository, each running the parts it has room for.
- **Split by role first, by area second.** The heavy engines (Valhalla, MOTIS, the search index) each go where there is room, and `wayline-server` calls them over the private network. When one area's data no longer fits a single host, split that engine by area and send each request to the host that covers it.
- **Read-only data is easy to spread; writes are not.** Search, places, routing graphs, timetables, tiles and packs are built once and copied to every host that needs them. Accounts are the only data that changes from requests, so they stay on one primary host with continuous backups to the other hosts.
- **No cluster software in the hot path.** No Kubernetes, no service mesh, no distributed database to start with. Plain NixOS hosts, a WireGuard network, Caddy in front, and the module switches the server already has.

## What "decentralised" can mean here

This page is about one operator's hosts. [Decentralising Wayline](decentralising.md) compares the options beyond that, including the device, self-hosted instances, mirrors and people keeping their own data.

| Kind | What it is | Fit for Wayline |
| --- | --- | --- |
| **Spread over your own hosts (pick now)** | One operator, several machines that share the work and cover for each other | Uses hardware that exists today. Every piece is a small step from the one-host plan |
| Federation | Independent operators each run a Wayline node for their own area, and nodes point clients at each other | Possible later on the same design ([below](#federation-with-other-operators-much-later)). Needs trust and versioning rules first |
| Peer to peer | Devices and servers share data directly, as with BitTorrent or IPFS | Too slow and unpredictable for answering searches and routes. Worth a look only for handing out large pack files, much later |

## Why it fits the plan already

The approved design was written so that splitting later needs no code changes inside modules:

- **Modules can be switched off** in configuration, so each host runs only the modules it should ([design](design.md#shape-of-the-system)).
- **Modules don't depend on each other.** What one needs from another goes through a trait in `wayline-kit`, so either side can move to another host.
- **Engines sit behind traits and are called over HTTP** (`RoutingEngine`, `TransitEngine`, `Geocoder`), so pointing an adapter at another host is a setting, not a change.
- **Data is built once and served read-only** as versioned releases with a manifest of file hashes ([data releases](data.md#data-releases)), which can be copied to any number of hosts and checked on arrival.
- **The coverage manifest** already names an API address for each region, for [several regions](port-plan.md#phase-7-several-regions-and-offline-routing-l).

## The recommended layout

A starting layout for a handful of small hosts. Which host gets which role depends on each machine's memory and disk, and is set per host in the NixOS configuration.

```mermaid
flowchart LR
    Client[Web and apps] --> F1[Front door A: Caddy and wayline-server]
    Client --> F2[Front door B: Caddy and wayline-server]
    subgraph Private[Private WireGuard network]
        F1 --> R[Routing host: Valhalla]
        F1 --> T[Transit host: MOTIS]
        F1 --> S[Search host: index and place store]
        F1 --> A[Accounts primary]
        F2 --> R
        F2 --> T
        F2 --> S
        F2 --> A
        B[Build host, when one is free] --> O[(Release store: copies on several hosts)]
        O --> R
        O --> T
        O --> S
        A -. continuous backup .-> O
    end
```

- **Front doors** run Caddy and `wayline-server` with the light modules (context proxies, packs catalog, live, and the API itself). They hold no data of their own beyond caches, so there can be two or more, and losing one loses nothing.
- **Engine hosts** each run one heavy engine with the data release it needs. The front doors call them over the private network.
- **The accounts primary** is the only host whose data changes from requests.
- **The release store** keeps finished data releases on more than one host, so a host that is rebuilt pulls its data back from the others.

With fewer hosts, roles share machines. With two hosts, for example: host one runs a front door, accounts and Valhalla; host two runs a front door, MOTIS and search, and keeps the second copy of releases and backups.

## Wayline's hosts today

Four machines are available now. Only one of them is an always-on server with room for the engines, so the work spreads by role, not by area, and everything that answers visitors stays on one host for now.

| Host | What it is | Role now |
| --- | --- | --- |
| **almaz** | Cloud VM, 4 ARM cores, 24 GB memory, block storage | **The serving host.** Caddy, `wayline-server` with every module switched on, Valhalla, the search index and place store, the accounts primary, MOTIS when transit arrives, and the current data release |
| **Jill** | Laptop at home, 4 cores (8 threads, x86), 16 GB memory, 128 GB SSD | **The build host.** Builds data releases (extracts, routing graphs, search index, tiles) away from the serving host, checks them, and sends them to almaz with `rsync` over the private network. Keeps a second copy of the accounts backups |
| **Znamya** | Cloud VM, 1 GB memory | **The watcher and off-site backup.** Checks almaz's `/healthz` and `/readyz` from outside and raises an alert when they fail. Holds a copy of the accounts backups in another provider's cloud. Runs the WireGuard hub or Headscale if the laptop can't be reached directly |
| **Pendragon** | Phone running NixOS in a virtual machine | **A test device, not a server.** Phones sleep, run on battery and change networks, so nothing visitors depend on runs here. Useful for testing the Android app and the ARM build |

What that means for the plan:

- **Two kinds of processor.** almaz and the phone are ARM (`aarch64-linux`), Jill is x86 (`x86_64-linux`). Data releases are the same files on both, so Jill can build them for almaz. Programs are built for each host's own kind by Nix.
- **Disk sets Jill's limit, not processor or memory.** With 128 GB, Jill builds one release at a time and deletes the inputs after the release has reached almaz. The North America routing graph may need fewer build threads to fit in 16 GB of memory; the build measures this in [phase 2](port-plan.md#phase-2-routing-m).
- **Builds leave the serving host.** Today almaz builds its own data, which takes processor time and disk from the live site. Moving builds to Jill is the first real use of several hosts, and it is the build host role in the NixOS module.
- **No second front door yet.** A second front door only helps if it can still answer when almaz is down, and the engines and data all live on almaz. That waits for a second always-on host with room for a copy of the engines.
- **Accounts backups go to two places.** Litestream sends the accounts changes to Jill and to Znamya, so a lost almaz loses at most the last few seconds of account changes, and the file can be restored on a new host.
- **The private network** has almaz and Znamya as the reachable ends, because both have public addresses, and Jill and the phone connect out to them. Nothing on Jill needs a port opened on the home router.

## Splitting by role

The first and simplest split. Each module or engine runs on the host with room for it.

- `wayline-server` gets one setting per engine address (for example the Valhalla URL), which already exists in the design. On a front door, `search` and `places` can either run in-process with a local copy of the index, or call a search host through the same `Geocoder` trait with an HTTP adapter.
- A module that moves to its own host runs the same `wayline-server` binary with only that module switched on. The front door forwards its paths there. No second program is written.
- Each engine host can have a second copy on another host when memory allows. The front door sends requests to whichever copy is healthy.

## Splitting by area

Needed once one engine's data for the whole coverage no longer fits any single host. Each area host holds the data for one area, built with an overlap at its edges.

| Engine | How it splits | The catch |
| --- | --- | --- |
| Search and places | One index per area. A query with a map position goes to the area that holds it; a query with no position goes to every area at once and the answers are merged by Wayline's own ranking score | Scores from separate indexes must be comparable, so ranking uses Wayline's own score (text match, importance, distance) rather than each index's raw score. Merging adds the slowest area's time |
| Street routing (Valhalla) | One routing graph per area, with an overlap | A route between two areas can't be planned by either half. Long trips need a host that holds both areas, a wider overlap, or a coarse long-distance graph |
| Transit (MOTIS) | One timetable set per area, which is how feeds already come | Trips that cross areas need both timetables in one MOTIS. Transitous stays the fallback |
| Live vehicles | Each feed is fetched by one host | Clients subscribe to the host that owns their area |
| Map tiles and packs | Static files, one set per area | None: files are copied, not computed |

The coverage manifest lists each area's polygon and the hosts that serve it. The front door finds the area for a request's coordinates with the same point-in-polygon lookup it uses for reverse lookup, and forwards there. Clients never need to know.

## The front door

- **Caddy** forwards each path to the hosts that serve it, with active health checks on `/readyz` and a load-balancing policy, so a host that is down or still loading data gets no traffic ([Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)).
- **Two front doors** on different hosts, both in DNS, so the site keeps answering if one machine goes down. Clients retry idempotent requests on the other address.
- **Static files** (web app, PMTiles, packs) are served by every front door from its copy, so tile traffic never touches the engines.

## Data releases on many hosts

- Releases are built once, on whichever host has room (the build already runs as a separate low-priority job), and never on each host separately.
- Finished releases go to a release store with copies on at least two hosts. [Garage](https://garagehq.deuxfleurs.fr/), an S3-compatible object store written for small self-hosted servers spread across sites and joined by ordinary internet links, fits this well. A plain `rsync` from the build host to each engine host is the simpler start.
- Each host pulls only the releases for its roles and areas, checks every file against the manifest hashes, and swaps to it the same way a single host does. Hosts can run different releases for a while; the API reports each release's date in `/meta`.

## Accounts: the one thing that writes

Accounts, sessions and sync are written by requests, so they need one place that decides what is true.

- **One primary.** The accounts module runs on one host. Front doors call it over the private network, so sign-in works through any front door.
- **Continuous backup.** [Litestream](https://github.com/benbjohnson/litestream) streams every change of the accounts SQLite file to S3-compatible storage (the release store above), with restore to a point in time. If the primary is lost, another host restores the file and becomes the primary in minutes. Its newer versions also take a lease in the store, so two hosts can't both act as primary by mistake ([Litestream's redesign](https://fly.io/blog/litestream-revamped/)).
- **Read-only answers stay up** while accounts are down: search, places, routes and transit don't need it.
- **Several writers later.** If accounts must keep working through the loss of a host without a manual step, the choices are PostgreSQL with streaming replication (already the [long-term storage plan](port-plan.md#long-term-after-the-port)) or [rqlite](https://github.com/rqlite/rqlite), which keeps SQLite but copies every write to several hosts through Raft. Both are later decisions.

## Limits that must stay global

Some limits protect an outside service and only work if one host counts for everyone. Each gets a single owner host, set in configuration, and other hosts go through it:

- **Photon's public server:** one request a second at most, across all hosts.
- **Transitous:** the daily request budget.
- **Upstream contact rules** for weather, air quality and Wikimedia, which are already cached by rounded location; one owner keeps one cache.

Per-visitor rate limits stay per front door. A visitor spread over two front doors gets at most twice the limit, which is acceptable; the limits are there to stop floods, not to meter use.

## The private network and deployment

- **WireGuard** joins the hosts, configured in NixOS. Engines and the accounts primary listen only on the private network, never on a public address. [Headscale](https://github.com/juanfont/headscale), a self-hosted coordination server for Tailscale clients, is an option if hosts sit behind home routers that need NAT traversal.
- **One deployment for all hosts.** Every host imports the same `services.wayline` module with its own roles switched on, and a NixOS deployment tool such as [Colmena](https://colmena.cli.rs/) pushes the whole set from this repository in one command.
- **Privacy between hosts.** Calls between hosts carry the same data the single host passes internally and nothing more: no visitor addresses or user agents are forwarded, and logs on every host follow the [privacy rules](operations.md#privacy-rules).
- **Watching it.** Each host exposes its metrics on the private network only. `/readyz` on a front door reports which engine hosts it can reach.

## What this changes in the port plan

Small additions, none of which delay the first phases:

- **Phase 0:** the NixOS module takes a list of roles per host, every engine and owner address is a setting, and engines listen only on a private address. The decision record for "one process" notes that one binary with module switches is also how work spreads across hosts.
- **Phases 1 to 3:** the context, routing and transit modules call their engines through a configurable address from the start (already planned), and the owners of global limits are settings.
- **Phase 4:** the search ranking score is Wayline's own and comparable between indexes, so a split by area later needs no ranking change. Measure each area's index size and memory, as planned, and decide per host what it holds.
- **Phase 7** becomes "several hosts and several areas" and can start earlier, as soon as one engine no longer fits the host it is on.

## Options weighed

| Need | Pick | Alternatives | Why |
| --- | --- | --- | --- |
| Running services on many hosts | NixOS hosts with role switches | Kubernetes (as [Catenary](https://github.com/catenarytransit/catenary-backend) uses), Nomad, Docker Swarm | A cluster scheduler adds a control plane that needs its own memory, upgrades and failure handling, which small hosts can least afford. Role switches in NixOS give the same placement with nothing extra running |
| Sharing data releases | rsync to start, Garage when there are three or more hosts | MinIO, Ceph, IPFS | Garage is built for this size and for links between sites. Ceph wants many disks and a lot of memory. IPFS is slow to find data and hard to predict |
| Keeping accounts safe | One primary plus Litestream | LiteFS, rqlite, PostgreSQL replication | LiteFS gets little upkeep now ([LiteFS status](https://community.fly.io/t/what-is-the-status-of-litefs/23883)). rqlite and PostgreSQL add a cluster to run, worth it only once losing a host for a few minutes is not acceptable |
| Joining the hosts | WireGuard in NixOS | Headscale with Tailscale clients, public addresses with TLS between hosts | WireGuard is built into the kernel and NixOS. Headscale helps if hosts can't reach each other directly |
| Deploying | Colmena | deploy-rs, `nixos-rebuild --target-host` per host | One command for every host, from the repository |

**Cost of the approach:** more machines to keep patched and watched, and a request that crosses hosts takes a few milliseconds longer than one inside a single process. Splitting by area brings real limits for long routes and trips across areas, so it waits until a single host can't hold the data.

## Federation with other operators, much later

The same pieces let other people run Wayline nodes for their own areas:

- The coverage manifest becomes a signed list that can include other operators' nodes, each with the areas and API version it serves.
- Clients and front doors send a request for an area to the node that covers it, and show whose node answered.
- Accounts stay on the person's home node. Other nodes never see them.

It needs rules on trust (who may add a node), on versions (nodes upgrading at different times) and on privacy (a visitor's request reaching another operator), so it is not part of the port.
