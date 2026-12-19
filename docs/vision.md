# Vision

Wayline is a proof of concept showing that a map built exclusively on free and open data can deliver a fast, modern, user-first experience—without a centralized gatekeeper or surveillance business model.

Today, the best everyday map experiences are locked behind massive, centralized platforms that track where you go and own the data you rely on. Open alternatives exist, but they often feel fragmented, dated, or built for GIS specialists rather than everyday people. Wayline bridges that gap by uniting open ecosystems—OpenStreetMap, Protomaps, Wikimedia Commons, Panoramax, MOTIS, and Valhalla—behind a single, polished interface that feels effortless to use.

Instead of relying on one giant cloud server to rebuild and host the entire planet at once, Wayline is designed around a decentralized network of small, independent regional servers working together. Keeping servers small makes maps fresher and easier to maintain: communities can update their own regions independently on their own schedules, and when multiple servers cover the same area, clients can automatically prioritize whichever server has the most recent data. Everyday users just open the map and go—getting fast local search, transit, and directions without ever needing to understand federation or pick an instance.

## Core principles

- **Exclusively free and open data:** Every layer—from roads and transit schedules to place photos and overviews—comes from open, community-maintained sources rather than proprietary silos.
- **Private by default:** No account is required to browse, search, or navigate; saved places, recents, and preferences stay on your device, and external lookups are designed to avoid exposing your IP address.
- **Small, independently updated servers:** Regional nodes can rebuild and publish fresh local data (map edits, transit schedules, places) without waiting on a planet-wide pipeline. When coverage overlaps, clients can favor the server with the freshest data and lowest latency.
- **Offline-first resilience:** Regions can be downloaded directly to your device for browsing and place search without an internet connection.
- **A map you can actually fix:** Rather than treating users as passive consumers, Wayline makes it simple to fix wrong hours, add missing places, or upload photos—sending every improvement straight back to OpenStreetMap and Wikimedia Commons for everyone.
