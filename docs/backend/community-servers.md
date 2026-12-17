# Many community servers, found automatically

How Wayline could work with a very large number of small servers run by other people (a university campus, a shopping centre, a hospital, a city), which the apps find and use on their own, with no one asking for a setting to be changed. It compares ways for apps to find those servers and decide how far to trust them, and sets out the plan. **Status: decided in December 2026 that Wayline becomes a federated system, built as part of the Rust port ([the plan](#the-plan)). A discovery standard that any app could use is a [future plan](#future-plans-a-discovery-standard-for-any-app), not part of the port.** It builds on [Decentralising Wayline](decentralising.md), options 3 and 6. The detailed build plan, including how others deploy a server, is [Building the federated system](federation.md).

## Contents

- [In short](#in-short)
- [What a community server is](#what-a-community-server-is)
- [What an app does with them](#what-an-app-does-with-them)
- [Ways to find servers](#ways-to-find-servers)
- [Comparison](#comparison)
- [Trust, spam and bad servers](#trust-spam-and-bad-servers)
- [Privacy](#privacy)
- [Browser limits](#browser-limits)
- [The plan](#the-plan)
- [What the port builds, phase by phase](#what-the-port-builds-phase-by-phase)
- [Open questions that depend on accounts](#open-questions-that-depend-on-accounts)
- [How this changes the decentralising order](#how-this-changes-the-decentralising-order)
- [Future plans: a discovery standard for any app](#future-plans-a-discovery-standard-for-any-app)
- [Further reading](#further-reading)

## In short

- **Two kinds of community server.** A *region server* answers everything for its area, like Wayline's own. An *overlay server* adds to the map inside a small area (indoor floors, rooms, a campus shuttle, events) and leaves the base map, routing and worldwide search to a region server. Most campuses and buildings would run overlays.
- **Finding servers is the hard part, and it is separate from serving.** Every server describes itself in one signed document: what it covers, what it offers, who runs it. How apps *find* those documents can change over time (a list built into the app, a signed registry, delegated regional registries, spatial DNS) without changing the servers or the map.
- **Trust matters more than discovery.** Once anyone can add a server, some will be wrong, slow, logging or scams. Trust tiers, coverage limits, source labels on every answer and a block list are what keep "anyone can host" safe.
- **Privacy:** looking up servers for where someone is looking reveals that place to whoever answers. Downloading the directory for a large area at once, and keeping it on the device, avoids that.
- **The plan:** Wayline becomes a federated system. Apps find servers through a signed registry that anyone can join by proving they control their domain, plus "add this server" links and QR codes. Delegated regional registries come later, once there are hundreds of servers and other maintainers.
- **In the port:** the server document, a server key, a `source` on every answer, namespaced ids, open CORS on public reads and an overlay kind go into the foundation phase, while the API types are written. Discovery and ranking go into `wayline-core` in phase 5, and the registry with self-registration comes with several regions in phase 7.
- **Later:** anything that depends on how accounts work across servers stays open until accounts are designed. A discovery standard that other apps could share, like [OpenFLAME](#5-spatial-dns-openflame), is a future plan.

## What a community server is

The same `wayline-server` binary with a different set of modules switched on, run by someone other than Wayline's operator.

| Kind | Example | Serves | Leaves to others |
| --- | --- | --- | --- |
| Region | A city or a country run by a local community | Tiles, search, places, routing, transit, packs for its area | Places outside its area |
| Overlay | A university campus, a shopping centre, a hospital, a stadium, a ski area | Indoor floors, rooms and their search, opening times of units inside, a shuttle's live times, events, private floor plans behind a sign-in | Base map, street routing, worldwide search |

A lot of what a campus would publish can go into OpenStreetMap directly, including indoor floors ([Simple Indoor Tagging](https://wiki.openstreetmap.org/wiki/Simple_Indoor_Tagging)), and then every Wayline server has it. An overlay server is for what OpenStreetMap doesn't hold: live data, data that changes daily, data only some people may see, and data its owner wants to keep control of.

### The server document

Every server publishes one document describing itself, at `/.well-known/wayline-server` and inside `GET /api/wayline/v1/meta`:

| Field | What it holds |
| --- | --- |
| `id` | A stable name, normally the server's domain |
| `name`, `operator`, `contact` | Shown to people as the source of answers |
| `kind` | `region` or `overlay` |
| `coverage` | GeoJSON polygons, simplified; for overlays an optional floor range |
| `modules`, `api` | What it serves and which API versions, as `/meta` already reports |
| `data_date` | When its data was last built |
| `access` | `public`, or `sign-in` with how to sign in |
| `privacy` | A link to its privacy policy and whether it follows Wayline's privacy rules |
| `key`, `signature` | The server's public key and a signature over the document |

The document changes rarely, so apps and registries cache it. Health and load stay in `/readyz` and the response headers, which change often.

## What an app does with them

1. **Know which servers cover the view.** The app keeps a directory of server documents for a large area around the person (how it gets them is the next section). When the view moves, it checks which coverage polygons the view touches. That check is on the device, so panning sends nothing anywhere.
2. **Check a candidate before using it.** For a server it hasn't used recently, it reads the document from the server itself, checks the signature against the key in the directory, and checks `/readyz`.
3. **Rank.** Overlays don't compete with region servers; they add to them. Among region servers: the trust tier first, then the smallest coverage that fits, then the newest data, then speed.
4. **Ask and merge.**
   - **Tiles, street routing, turn-by-turn:** one region server wins, so style and instructions stay consistent.
   - **Search and places:** ask the winning region server and every overlay in view, then merge. Results with the same OpenStreetMap id are joined; each result keeps its `source`.
   - **Overlays:** drawn on top of the base map inside their coverage, for example as floors in the floor picker.
5. **Show the source.** Every place, result and layer says which server it came from, the way an attribution line does.
6. **Fall back.** If nothing covers an area, or every candidate fails, the app uses Wayline's own server and its worldwide fallbacks, as today.

A trip that crosses two region servers is planned by stitching: each server routes its part and the app joins them at a shared point such as a station. That is weaker than one server planning the whole trip, so long trips should prefer a server that covers both ends when one exists.

## Ways to find servers

### 1. A list built into the app

What Wayline does today, with one entry. Simple and safe, but every new server needs a new app release. Stays as the fallback in every design.

### 2. A signed registry

One file of server documents, kept in a public git repository, signed with the registry's key, and published as static files that anyone can mirror. People add a server with a pull request, the way [Transitous](https://transitous.org/doc/) adds regions. The file is split by large area (for example one shard per country or per coarse grid cell), so an app downloads only its part and caches it for days.

- **Scale:** thousands of servers fit in a few megabytes, split into shards of kilobytes.
- **Trust:** one place to review, label and remove servers. Also one place that can be pressured or make mistakes; mirrors and signatures stop it being changed in transit, and a public history of the file shows every change.
- **Cost:** small. A repository, a check that validates documents in CI, a signing step and a download step in the apps.

### 3. Open self-registration

Add to option 2 a way in that needs no reviewer: an operator publishes `/.well-known/wayline-server` on their domain and submits the domain. A small service fetches the document, checks it is valid and signed by the key it names, checks the coverage is within limits for an unreviewed server, and adds it to the registry as **unreviewed**. It re-checks every server regularly and drops ones that disappear. Reviewers can later promote a server to **reviewed**.

This is what makes "anyone can host their campus and the app picks it up" true without a person approving each one, and it is how [Let's Encrypt](https://letsencrypt.org/how-it-works/) proves control of a domain: by asking for a file at a well-known address.

### 4. Delegated regional registries

When one registry has too much to review, it lists other registries instead of servers: a country or city community runs its own signed registry for its area, and the root registry says which registry covers which polygon. This is the pattern of [LoST and its mapping architecture](https://www.rfc-editor.org/rfc/rfc5582.html) (RFC 5222, RFC 5582), built for emergency services: authoritative servers organised by region, and "forest guides" that know which tree covers which area, with coverage regions signed by the responsible authority. Apps follow the delegation the same way they would follow DNS.

- **Trust:** each region's maintainers decide for their area; the root only decides who maintains which region.
- **Cost:** moderate. The document format and signing are the same as option 2; the new part is following delegations and checking a chain of signatures.

### 5. Spatial DNS (OpenFLAME)

[OpenFLAME](https://arxiv.org/abs/2411.04271) puts the directory into DNS. A location is turned into S2 cells, each cell into a domain name, and new record types wrapped in TXT records say who serves that cell: `MAPSERVER` (like a CNAME, pointing at a map server), `MAPZONE` (like NS, delegating a sub-zone) and `MAPDS` (like DS, for signing a delegation). Several records can exist for one cell, so zones and servers can overlap, and a client must follow every delegation chain, not just one. Trust is a DNSSEC-style chain of signatures from trust anchors the client is configured with.

- **Strengths:** delegation and caching are DNS's own, so it scales to very many servers and zones with no central service. Anyone with a domain can run a zone.
- **Costs:** a client issues about 40 lookups per view change, most answered from its cache (the paper's traces show a median of 4 uncached). Browsers can't send DNS queries themselves, so the web app needs DNS over HTTPS, which tells the resolver the cells being looked at. Running zones with DNSSEC-style signing is real work for each operator. It is a research system without other users yet.
- **Fit:** good as a later backend for the same server documents, if it gains wider use. A `MAPSERVER` record would point at a server whose `/.well-known/wayline-server` says the rest.

### 6. Servers that tell each other

Each server lists its neighbours, and servers pass new servers along, as LoST's forest guides peer with each other or as fediverse servers learn about each other. No central list at all. The cost is spam: anyone can announce anything, and every server needs rules about whom to believe. Useful between a small number of trusted region operators; not a way for apps to find thousands of overlays.

### 7. Peer to peer lookup

A distributed hash table holding (area, server) pairs, as the [P2PSAM](#further-reading) paper proposes, or signed records in BitTorrent's DHT. No servers to run, but browsers can't join a DHT, lookups can be slow and unpredictable, and spam has no natural limit. Not recommended for discovery.

### 8. Announcements on an open protocol

A server operator publishes their server document as a record in their own account on an open network such as the AT Protocol, where the account is tied to their domain. An indexer collects these records into a registry like option 2. Registration then needs no pull request or submit form, and the operator's identity is their domain. Worth watching as place and location record types mature there; the registry is still needed for apps to download.

### 9. Add by link, QR code or local network

A campus prints a QR code or shares a link that opens Wayline and adds its server. Native apps can also find a server on the local Wi-Fi network (DNS-SD/mDNS). The person chooses it, so trust is clear and it works for private servers that should never be listed. Needs no directory at all, and is a good companion to any of the others.

## Comparison

| Way | Anyone can add a server | Spam and bad servers | Privacy of lookups | Works in the browser | Cost to start | Scales to |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Built-in list | No | None | Nothing sent | Yes | None | A few |
| 2. Signed registry | By pull request | Reviewed | Coarse area only | Yes | Small | Thousands |
| 3. Self-registration | Yes | Limits and tiers | Coarse area only | Yes | Small | Thousands |
| 4. Delegated registries | Yes, per region | Each region's rules | Coarse area only | Yes | Moderate | Very many |
| 5. Spatial DNS | Yes, per zone | Each zone's rules | Cells leak to the resolver | Only through DNS over HTTPS | Large | Very many |
| 6. Servers tell each other | Yes | Hard | Depends on the server asked | Yes, through a server | Moderate | Tens of operators |
| 7. Peer to peer | Yes | Hard | Peers see lookups | No | Large | Uncertain |
| 8. Open protocol | Yes | Indexer's rules | Coarse area only | Yes | Moderate | Very many |
| 9. Link or QR code | One person at a time | The person chose it | Nothing sent | Links yes, local network no | Small | Any |

## Trust, spam and bad servers

What a bad or broken server could do, and what stops it:

| Risk | Defence |
| --- | --- |
| Claims a huge area to capture requests | Unreviewed servers have a coverage cap (an area limit per server and per domain), and overlays only ever add to their own polygon. A region server can't outrank a reviewed one unless it is reviewed too |
| Puts a tiny polygon over a busy place to win ranking | Overlays never replace region answers; they only add results, each labelled. Unreviewed overlays aren't shown at all unless the person turns them on, or opened the server by link |
| Wrong or fake places, scam phone numbers or links | Every answer shows its source; links and phone numbers from unreviewed servers are marked as such. Results that duplicate an OpenStreetMap place are joined, and OpenStreetMap's values win for fields both have |
| Logs who looks at what | Apps send no cookies, ids or referrer to community servers, and contact one only while the view is inside its coverage. Reviewed servers publish a privacy policy that follows Wayline's privacy rules. This can't be enforced technically, so the tier is shown |
| Slow or down | Short timeouts per server, results shown as they arrive, and a server that keeps failing is skipped for a while |
| Taken over, or its key stolen | The document is signed; a new key needs the registry to accept it. A signed block list in the registry removes servers from every app at the next update |
| A registry showing different lists to different people | Registry files are public in git and mirrored, so anyone can compare them |

The tiers, from most to least trusted: **Wayline's own**, **reviewed**, **unreviewed** (off by default, or shown with a label), and **added by the person** (they chose it, so it is on for them).

## Privacy

- **Lookups reveal where someone is looking.** Any design that asks a remote service "who serves this spot?" each time the view moves tells that service where the person is looking. Downloading the directory shard for a large area (a country, say) and checking coverage on the device tells the registry only the large area, once every few days. Spatial DNS sends finer cells to the resolver each time the cache misses.
- **Each community server sees requests for its area.** That is unavoidable if it answers them, so apps send as little as possible: no cookies or tokens unless the person signed in to that server, no referrer, and no request before the view is inside its coverage.
- **Sign-ins are per server.** A private campus server has its own sign-in, and its token is never sent anywhere else.
- **No list of people.** Registries serve static files and keep no record of who downloaded what beyond normal, short-lived web logs.

## Browser limits

Native apps can use any network method; the web app can't.

- **No DNS, peer to peer or local network discovery** from a web page. The web app can only use HTTPS: registries, server documents and links (options 1 to 4, 8 and links from 9). Spatial DNS needs a DNS-over-HTTPS service, or a Wayline server to look things up for it.
- **CORS.** A community server must let the web app's pages call it. Public, read-only endpoints should answer any origin without credentials (`Access-Control-Allow-Origin: *`), which is safe because they use no cookies. Endpoints that need a sign-in keep an allow-list.
- **Content Security Policy.** The web app has to be allowed to connect to servers it doesn't know in advance, so its `connect-src` can't list them all. Either it allows any HTTPS origin for API calls, or it sends community requests through Wayline's own server, which then sees them. Direct is better for privacy; the policy should still forbid scripts and frames from those servers.
- **HTTPS only**, so every community server needs a certificate; tools like Caddy make that automatic.

## The plan

Wayline becomes a federated system: many servers, run by Wayline's operator and by others, that the apps find and combine on their own. The port builds it in steps, so each phase still leaves a working site.

1. **Foundation phase:** the server document, the server key, `source` fields, namespaced ids, open CORS for public reads and the overlay kind ([below](#what-the-port-builds-phase-by-phase)). Wayline's own server is the only entry in the built-in list (option 1). Nothing changes for people using the apps yet, but every answer already says where it came from.
2. **Phase 5, shared core:** discovery, coverage checks, ranking and merging in `wayline-core`, behind one interface, with the built-in list as its first source. Every client uses the same code, so the web and native apps behave the same.
3. **Phase 7, several regions:** the signed registry (option 2) with open self-registration (option 3) and add-by-link (option 9). Wayline's own regional servers are the first entries, so the registry is in real use before anyone else joins. This is enough for "anyone can host their campus and the app picks it up", in every client including the web app, with no new kind of service beyond a small checker and static files.
4. **After the port, when one registry has too much to review:** delegated regional registries (option 4), with the same documents.

Not planned: servers gossiping to each other at large scale (option 6), peer to peer lookup (option 7) and spatial DNS (option 5), which belongs to the [future plans](#future-plans-a-discovery-standard-for-any-app).

## What the port builds, phase by phase

| What | Phase | Where | Why then |
| --- | --- | --- | --- |
| The server document in `/meta` and at `/.well-known/wayline-server`, with coverage, kind, operator, access and privacy fields | 0, step 3 | `wayline-model`, the `meta` route | `/meta` is being defined now; adding required fields after clients ship is a breaking change |
| Namespaced ids: `osm:…` and `feed:…` as today, and `{server-id}:{local-id}` for a server's own features. A server id is always a domain name with at least one dot, so it can never be mistaken for `osm` or `feed` | 0, step 3 | The id rules in [API](api.md) | So ids from many servers never collide |
| A `source` field on every result, place and layer | 0, step 3, then each module as it is ported | `wayline-model` response types | Merging and labelling need it, and it can't be inferred later |
| Public read endpoints answer any origin without credentials | 0, step 3 | CORS settings in `wayline-server` | Community servers run the same binary, so the default must already work for them |
| An `overlay` kind, valid with only some modules switched on | 0, step 3 | Module settings, `/meta` | Already almost true; needs only the kind and its rules |
| A server key and a signed document | With the first signed data release | `wayline-core`, sharing the Ed25519 code planned for [signed releases](decentralising.md#the-one-thing-to-build-first-signed-releases) | One signing scheme for releases and servers |
| Discovery, coverage checks, ranking and merging behind one interface, with the built-in list as the first source | 5 | `wayline-core`, used by the apps and by the [front door](many-servers.md#the-front-door) | The apps call one interface; registries and delegation plug in behind it without changing map, search or routing code |
| The signed registry, self-registration checker, add-by-link and the block list | 7 | A registry repository, a small checker service, the apps | Wayline's own regions are its first users |

Not in the port: delegation, DNS, gossip and peer to peer.

## Open questions that depend on accounts

[Accounts across servers](accounts-across-servers.md) proposes answers to these. The questions as they were first asked:

- Whether one account works on every server, each server keeps its own accounts, or a person signs in to other servers with an account from a server they already use.
- How someone signs in to a private overlay, such as floor plans only a campus's staff may see, and where that server's token is kept on the device.
- Whether saved places and lists sync through Wayline's own server only, or through any server the person chooses, and how that fits with [end-to-end encrypted sync](decentralising.md#7-people-keep-their-own-data-encrypted).
- Whether reviews and edits made on a community server belong to that server, to the person, or to Wayline.

The foundation phase leaves room for all of them: the `access` field already says whether a server needs a sign-in and how, and tokens are kept per server.

## How this changes the decentralising order

[Decentralising Wayline](decentralising.md#recommended-order) recommends signed releases first. This page adds one step alongside it: put the server document, `source` fields, namespaced ids and open CORS for public reads into the API types while they are being written in the foundation phase. Federation then moves from "later, if wanted" into the port, through the registry and self-registration in phase 7.

## Future plans: a discovery standard for any app

**Not part of the port.** Decided in December 2026: a standard that any app could use is too much to design now, above all because how accounts will work across servers isn't known yet. Wayline's own federation comes first, and this stays here for later.

The idea, in the spirit of [OpenFLAME](#5-spatial-dns-openflame) and the Spatial Name System: the directory of "who serves this area" would not belong to Wayline. Any map, campus, transit or game app could publish and look up servers in it.

- **A neutral directory.** Entries say who serves an area and which services they offer, signed by the operator, with nothing Wayline-specific in them. It could live in a registry like option 2, in delegated registries like option 4, or in spatial DNS like option 5.
- **Named services.** Each entry lists services by name, for example a neutral `tiles` or `indoor` service, and app-specific ones such as `wayline:transit`, `wayline:offline-packs` or `wayline:reviews`. An app uses the entries that offer services it understands and ignores the rest.
- **Wayline on top.** A Wayline server would still publish its full server document behind `/meta`; the neutral entry only points at it. Wayline's own signed list of reviewed servers would sit on top of the shared directory, so trust stays Wayline's decision even when discovery is shared.
- **A lookup module.** The Rust server could answer lookups for the directory as one more module, for clients that can't follow it themselves, such as the web app with spatial DNS.

What would need settling first: how accounts and sign-ins work across servers ([open questions](#open-questions-that-depend-on-accounts)), who maintains the neutral format, and whether other apps want to share it. The server document built in the port is kept small and separate from the rest of `/meta`, so it can be mapped onto a neutral entry later without changing clients.

## Further reading

- OpenFLAME: A Federated Spatial Naming Infrastructure, [arXiv:2411.04271](https://arxiv.org/abs/2411.04271).
- Where on Earth is the Spatial Name System? Gibb, Madhavapeddy, Crowcroft, ACM HotNets 2023.
- LoST, [RFC 5222](https://www.rfc-editor.org/rfc/rfc5222.html), and its mapping architecture, [RFC 5582](https://www.rfc-editor.org/rfc/rfc5582.html).
- An Architecture for Spatial Networking (Bifröst), [arXiv:2507.22687](https://arxiv.org/abs/2507.22687): local nodes that work alone and reach global services only through gateways.
- A New Fully Decentralized Scalable Peer-to-Peer GIS Architecture (P2PSAM), ISPRS Congress 2008.
