---
layout: default
title: Design
section: design
---

# Design

Wayline keeps the map in view while people search and explore. It borrows familiar interaction patterns from Google Maps and uses its own styling, Lucide icons, and light and dark themes.

## Search and place details

- Search covers named places, addresses, and coordinates. Nearby categories help people browse when they do not have a specific destination in mind.
- On wide layouts, keep the results list, selected place, and map visible together during category browsing. On smaller screens, present the selected place in a compact panel.
- Give common actions such as Directions, Save, Nearby, and Share a consistent location. Use Overview for the place summary and practical details. Use Reviews for attributed community reviews and About for the longer description and accessibility details.
- Keep important map labels readable as the map gets crowded. Match transit and point-of-interest symbols to their categories. Keep hover, focus, and selection states easy to distinguish.

## Privacy and offline use

Saved places are stored in the browser. A local named-place index supplies quick suggestions without sending each keystroke to a search service. Submitted address queries and directions can use the configured self-hosted MOTIS service. The offline map download includes the regional map and search assets. Routing and live transit depend on the services available to the client.

Keep data sources and attribution visible. Link to the original source for imported descriptions and photos and offer a path back to OpenStreetMap for map corrections.

[Architecture notes](https://github.com/Bishop-V/Wayline/blob/main/docs/architecture.md)
