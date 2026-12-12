# Notes for contributors and coding agents

## Google Maps behaviour is reference material

Wayline follows Google Maps for where things are and how they behave, in its own look. Google doesn't publish its source or most of its rules, so we keep our own record in [docs/google-maps/](docs/google-maps/README.md).

- **Read first.** Before changing search, place pages, the map style, layers, directions, Recents, saved places, the map menu, editing or keyboard handling, read the matching page in `docs/google-maps/`.
- **Always document what you match.** Any change that copies or matches a Google Maps behaviour must also record that behaviour in `docs/google-maps/` in the same pull request: what Google Maps does, where it was seen, and the date. Cite a source link (Google's help pages, blog or developer docs first, then reliable news), or, when it came from looking at Google Maps or from a screenshot someone shared, add it to [observations.md](docs/google-maps/observations.md) as an observation.
- **Record Wayline's stance.** Wayline doesn't have to match Google Maps exactly. Every behaviour in those pages says whether Wayline **Matches**, **Partly** matches, **Won't match** (a deliberate choice, with the reason), **Doesn't match** (no decision made), or is **Not checked** ([how to mark it](docs/google-maps/README.md#how-to-use-these-notes)). When a change decides not to follow a Google behaviour, record that and why in the same pull request. When you can't give a reason, say plainly that Wayline doesn't match it.
- **Keep "Wayline today" current.** When a change alters a feature listed in those pages, update its "Wayline today" entry and its stance too.
- **Behaviour, not assets.** Match behaviour and placement; never copy Google's text, icons, colours or images.

## Other guides

- [Architecture](docs/architecture.md): how the map, search, place details and offline downloads work.
- [Moving a server](docs/migration.md): steps a live server needs after a change.
- Every feature must work in any city. Don't add data, bounds or defaults for one city to shared code; regional values belong in `config/region.json`.
