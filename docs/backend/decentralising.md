# Decentralising Wayline

The ways Wayline could depend less on any one server or operator, what each would take, and which to do first. **Status: options, not decided yet.** Nothing here changes the approved plan until it is chosen. [Running on many small servers](many-servers.md) covers the first step, spreading one operator's work over several hosts; this page looks further.

## Contents

- [In short](#in-short)
- [What is central today](#what-is-central-today)
- [The options](#the-options)
  - [1. Do more on the device](#1-do-more-on-the-device)
  - [2. Spread over your own hosts](#2-spread-over-your-own-hosts)
  - [3. Anyone can run their own Wayline](#3-anyone-can-run-their-own-wayline)
  - [4. Mirrors for the map files](#4-mirrors-for-the-map-files)
  - [5. Peer to peer for data files](#5-peer-to-peer-for-data-files)
  - [6. Federation of community nodes](#6-federation-of-community-nodes)
  - [7. People keep their own data, encrypted](#7-people-keep-their-own-data-encrypted)
  - [8. Open social protocols for public data](#8-open-social-protocols-for-public-data)
  - [Not recommended](#not-recommended)
- [Comparison](#comparison)
- [Recommended order](#recommended-order)
- [The one thing to build first: signed releases](#the-one-thing-to-build-first-signed-releases)

## In short

- **Decentralising is three separate questions:** where answers are computed (device, one server, many servers), who serves the data files (one host, mirrors, peers), and who holds a person's own data (our server, their devices, their own account on an open network). Each has its own options and they can be mixed.
- **The biggest step is the device.** Every answer a phone can compute from a downloaded pack needs no server at all. The plan already has packs and offline downloads; pushing search, place details and routing onto the device does more for independence than any server layout.
- **Then make Wayline easy to run elsewhere**: self-hosted instances that any app can point at, and mirrors for the map files, both resting on signed data releases.
- **Personal data moves to the person**: saved places and lists sync between their devices end to end encrypted, so any server that relays them can't read them.
- **Federation and peer to peer come later**, once there are other people running nodes. Blockchains and fully peer-to-peer answering are not worth it for a map.
- **Build signing first.** Signing data releases and packs is small, fits the data release work, and is what makes mirrors, peer to peer and federation safe later.

## What is central today

| Part | Who it depends on now | After the port plan |
| --- | --- | --- |
| Search, places, routing, transit answers | The live host | Still one operator, possibly over [several hosts](many-servers.md) |
| Map tiles and packs | The live host serves the files | Same, with downloads for offline use |
| Data builds | One operator builds from OpenStreetMap and transit feeds | Same, on a [build host](many-servers.md#an-example-with-four-hosts) |
| Accounts, saved places, lists | Our accounts store | Same, one primary with backups |
| Outside services | Photon, Transitous, weather, air quality, Wikimedia, Mangrove | Each behind a trait, so another can replace it |

The sources themselves are already open and shared: OpenStreetMap, open transit feeds, [Transitous](https://transitous.org/doc/) (a community-run transit routing service whose regions are added by contributors through pull requests), Wikidata and Mangrove's open reviews. What is central is our serving of them.

## The options

### 1. Do more on the device

Ship more of each area's data in packs and answer from the phone, falling back to the server only for what a pack can't hold.

- **What already exists:** offline downloads, the pack format with parts listed by hash, and `wayline-core`, which builds for phones and the browser so offline answers match online ones ([data](data.md#offline-packs)).
- **What it adds:** search and place details from the pack (the core already reads packs), and street routing on the phone with Valhalla once measured ([phase 7](port-plan.md#phase-7-several-regions-and-offline-routing-l)). [Organic Maps](https://wiki.openstreetmap.org/wiki/OrganicMaps) shows the whole app can work this way, with downloaded maps, search and routing and no server for answers.
- **Limits:** transit timetables and live vehicles change too often for packs, and a pack costs phone storage. Worldwide search without a pack still needs a server.
- **Cost:** moderate, and mostly work the plan already has. The main new work is making the device the first choice instead of the fallback.

### 2. Spread over your own hosts

One operator, several machines, as in [Running on many small servers](many-servers.md). Survives one host failing and uses small machines, but everything still depends on one operator. Already planned.

### 3. Anyone can run their own Wayline

Make a Wayline server easy for anyone to run for their own area, and let the apps point at any server. Every instance stands alone; there are no links between them. [Headway](https://wiki.openstreetmap.org/wiki/Headway), a self-hostable maps stack in Rust, works this way.

- **What already exists:** one binary, one NixOS module, settings with defaults, modules that switch off, coverage as data, and `/meta`, which tells a client what a server offers.
- **What it adds:** a server address setting in each app (with ours as the default), a container image beside the Nix package for people who don't use NixOS, published data releases so a new instance can download a release instead of building one, and a short "run your own" guide.
- **Limits:** each instance only knows its own area, and someone moving between areas switches servers by hand. Accounts don't move between instances.
- **Cost:** small. Most of it is packaging and docs, and it suits the GPL licence.

### 4. Mirrors for the map files

Let anyone mirror the static files (tiles, packs, data releases), the way Linux distributions and OpenStreetMap's planet files are mirrored. Clients and servers download from whichever mirror is close and check every file against the signed manifest.

- **What it adds:** signed manifests (below), a list of mirrors in the coverage manifest, and download code that tries mirrors in turn and refuses a file whose hash is wrong.
- **Limits:** mirrors serve files, not answers, so searches and routes still need a server. A mirror could stop updating, which the manifest's date shows.
- **Cost:** small once releases are signed. It also takes download traffic, the largest share of bytes, off our hosts.

### 5. Peer to peer for data files

Share large files directly between machines instead of through a server. Versions and status below are as of December 2026.

| Way | What it is | Fit |
| --- | --- | --- |
| BitTorrent | The long-standing way to share large files. OpenStreetMap already [publishes planet files as torrents](https://blog.openstreetmap.org/2021/06/18/openstreetmap-rss-torrent-functionality-for-planet-files) | Good for whole data releases between hosts and for people running their own instance |
| [iroh](https://iroh.computer/blog/v1) | A Rust library for direct, encrypted connections between devices addressed by key, with hole punching through home routers and public relays as a fallback. Version 1.0 came out in June 2026; its file transfer crate, iroh-blobs, is still before 1.0 | Good for hosts behind home routers (like a laptop build host), and later for phones sharing a pack with each other nearby or with no internet |
| IPFS | Content-addressed files on a global network | Finding a file can be slow and unpredictable, and it adds a daemon. Not a good fit |

- **Limits:** peer to peer suits files that are built once and read many times, not live answers. A search can't wait for peers to be found.
- **Cost:** BitTorrent for releases is small. iroh between hosts is moderate. Phone-to-phone sharing is larger, because it needs app work on both platforms.

### 6. Federation of community nodes

Independent operators run Wayline nodes for their own areas, and the nodes know about each other, so one app works everywhere and each request goes to the node that covers it. This is how [many small servers](many-servers.md#federation-with-other-operators-much-later) describes the long term.

- **What it adds:** a signed directory of nodes, each with its coverage polygons, API version and contact; forwarding by area in front doors and clients; and showing whose node answered.
- **Hard parts:**
  - **Trust:** who may add a node, and what happens when one gives wrong answers or logs requests. A request reaches another operator, so the privacy promise depends on them too.
  - **Versions:** nodes upgrade at different times, so the API must stay compatible across versions (the plan's no-breaking-changes rule inside v1 helps).
  - **Seams:** a route or a trip that crosses two nodes' areas can't be planned by either alone.
- **Cost:** large, and only worth it once other people want to run nodes. Option 3 comes first and grows into this.
- **Decided (December 2026):** Wayline becomes a federated system as part of the port; see [the plan](community-servers.md#the-plan).
- **Very many small servers:** how apps could find thousands of community servers (a campus, a shopping centre, a city) on their own, and how far to trust them, is worked out in [Many community servers, found automatically](community-servers.md).

### 7. People keep their own data, encrypted

Saved places, lists and opted-in history live on the person's devices and sync between them **end to end encrypted**. The server only passes encrypted changes along, so it can't read them, and any server, or a direct device-to-device link, can carry them.

- **How:** a local-first data library such as [Automerge](https://automerge.org/blog/automerge-3/) (a sync engine for apps that work offline and merge changes, with a Rust core), with the changes encrypted on the device before they leave it. iroh also offers Automerge sync directly between devices.
- **What it changes in the plan:** phase 6's `/sync` becomes a relay for encrypted changes instead of a store the server can read. Recovering an account on a new phone needs a recovery key or another signed-in device, because the server can't restore what it can't read.
- **Limits:** no server-side features over personal data (fine for Wayline, which doesn't want them). A lost recovery key means lost lists.
- **Cost:** moderate. It is best decided before phase 6 is built, because changing the sync format afterwards means a migration.

### 8. Open social protocols for public data

For things people share in public (reviews, public lists, check-ins), use an open network where the person's account and data live with them, not with Wayline.

Status of these protocols is as of December 2026.

| Protocol | What it is | Fit for Wayline |
| --- | --- | --- |
| [AT Protocol](https://atprotocol.dev/location-data-on-at-protocol-the-second-community-fund-project/) | Bluesky's protocol: each person's data lives in a repository on a server they choose, in record types called lexicons | Public lists and reviews could be records in the person's own repository. Place and location lexicons are early: a venue lexicon is being written by the community, and a basic location one is planned |
| ActivityPub | The protocol behind Mastodon: servers send posts to each other | Fits posting reviews to followers, less so storing lists |
| Mangrove | Open reviews, already used by Wayline, signed by keys the reviewer holds | Already decentralised in this sense. Keep it as the review source |
| Nostr, Solid | Signed events through relays; personal data stores | Small map communities; not worth building for first |

- **Cost:** moderate per protocol. It makes most sense after accounts exist, and once the AT Protocol place lexicons settle.

### Not recommended

- **Blockchain or token-based maps.** They add fees, wallets and speculation to something OpenStreetMap already solves as a commons, and don't make answers faster or more private.
- **Fully peer-to-peer answering.** Searches and routes need to answer in well under a second. Finding peers that hold the right data, and trusting their answers, can't promise that.

## Comparison

| Option | Survives our server going down | Anyone can take part | Privacy | Work | When |
| --- | --- | --- | --- | --- | --- |
| 1. On the device | Yes, for downloaded areas | Not needed | Best: nothing leaves the phone | Moderate, mostly planned | Phases 5 and 7 |
| 2. Own hosts | One host, yes | No | Same as now | Small | Planned |
| 3. Self-hosted instances | Yes, on other instances | Yes | The person picks whom to trust | Small | After phase 5 |
| 4. Mirrors | Files only | Yes | Downloads seen by the mirror | Small | After phase 5 |
| 5. Peer to peer files | Files only | Yes | Peers see what is shared | Small to moderate | Releases soon; phones later |
| 6. Federation | Yes | Yes, with trust rules | Depends on each node | Large | After 3, when others want to run nodes |
| 7. Own data, encrypted | Personal data, yes | Not needed | Best: server can't read it | Moderate | Decide before phase 6 |
| 8. Open protocols | Public data, yes | Yes | Public by nature | Moderate | After accounts |

## Recommended order

1. **First:** sign data releases and packs (below), as soon as releases are built by `wayline-build`. Small, and every later option rests on it. Alongside it, while the API types are written in the foundation phase, add the server document, `source` fields and namespaced ids that [community servers](community-servers.md#what-the-port-builds-phase-by-phase) need.
2. **Before phase 6:** choose end-to-end encrypted sync (option 7), so personal data never sits readable on any server and the sync format doesn't have to change later.
3. **With phases 5 and 7:** make the device the first choice for downloaded areas (option 1).
4. **After the port:** self-hosted instances with a server setting in the apps (option 3), mirrors for files (option 4), and torrents for whole releases (option 5).
5. **Federation, now part of the port (decided December 2026):** community servers found through a signed registry, self-registration and links, built in phases 0, 5 and 7 as [community servers](community-servers.md#the-plan) sets out. Delegated regional registries follow after the port.
6. **Later, if wanted:** iroh for phones sharing packs, open protocols for public lists and reviews (option 8), and a [discovery standard for any app](community-servers.md#future-plans-a-discovery-standard-for-any-app).

## The one thing to build first: signed releases

Release and pack manifests already list every file's hash ([data](data.md#data-releases)). Signing the manifest with a key that only the build host holds means a client or server can take files from anyone (a mirror, a torrent, another phone) and still know they are genuine and unchanged.

- **How:** an Ed25519 signature over the manifest, made by `wayline-build`, checked in `wayline-core` (so servers, phones and the browser check it the same way). The public key ships with the apps and the server; a list of keys allows replacing one.
- **Where it goes:** signing in `wayline-build`'s `release` step, which writes the manifest, and the check in `wayline-core` with packs in [phase 5](port-plan.md#phase-5-shared-core-and-packs-l). It adds no service and no running cost.
