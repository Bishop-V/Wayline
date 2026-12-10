# Rendering performance findings

The comparison used the working tree at the start of the audit as the baseline, including the map changes already underway. Both versions used the same Calgary data, a 1280 × 900 Chromium viewport, and the same camera positions. WebGL ran under software rendering. These measurements describe JavaScript work on this machine. End-to-end frame rates on physical devices still need measurement.

| Measurement | Before | After |
| --- | ---: | ---: |
| Median time to lay out pins at a settled downtown view, zoom 15, 12 passes | 22.4 ms | 7.8 ms |
| Full MapLibre feature queries across those passes | 2,556 | 12 |
| Visible and buffered pins at that view | 153 | 153 |
| Existing SVG icons replaced when typing a search query | 74 | 1 |
| Additional PMTiles requests when switching Canvas themes at a warm view | 4 | 0 |

## What changed

- WebGL checks the renderer’s symbol collision index when testing space for a place label. It retains a full-query fallback. Across 2,940 sampled rectangles at three zoom levels and in light and dark themes, the fast check agreed with the public MapLibre query every time. Repeat this comparison when upgrading MapLibre because the fast path uses its placement internals.
- Both renderers move buffered pins with the map and refill the buffer after a pan consumes half its margin. Canvas also reuses decoded vector tiles across theme changes.
- Search and place controls create SVGs when they are added. Updating a control no longer rebuilds icons throughout the page.
- Place details and navigation become usable while the cover photo decodes. Browser checks held the photo request open, then released it and opened the gallery. Separate checks returned a missing image and confirmed the detail tabs still worked. Following a locality to a hotel, going Back, and closing details passed in both the shared and wide category layouts on both renderers.
- Shared links now resolve OpenStreetMap IDs for records supplied only by the basemap. The current regional index contains 3,014 such records with an OSM reference. A missing archive now leaves a visible error after WebGL goes idle.
- Route rendering and GPX export reuse decoded route geometry. Duration badges stay on the route when cycling returns many alternatives.

## Cold startup on a mobile viewport

**A small index for the opening zoom gave the largest improvement.** The current Calgary index contains 28,309 place records and transfers 1,217,080 bytes with gzip. A test build served the 612 POI records eligible at or below zoom 13.5, using Wayline’s existing zoom thresholds and source order. Its index transferred 28,781 bytes. On the default mobile view, each renderer produced the same pin names, label text, label sides, and rounded screen positions as its full-index control. WebGL placed 14 pins and Canvas placed 15, including pins in the surrounding buffer.

| Index and request timing | WebGL first clickable pin | WebGL ready to first pin | Canvas first clickable pin | Canvas ready to first pin |
| --- | ---: | ---: | ---: | ---: |
| Current full index | 3.68 s | 1.40 s | 3.86 s | 1.38 s |
| Full index, low-priority preload at renderer startup | 3.03 s | 0.59 s | 3.09 s | 0.59 s |
| Zoom-filtered index, current request timing | 2.69 s | 0.24 s | 2.87 s | 0.25 s |

Each value is the median of three fresh Chromium launches using the production bundle, a 390 × 844 CSS pixel viewport, device pixel ratio 2, 4× CPU throttling, 80 ms network latency, and 10 Mbps download bandwidth. WebGL used software rendering. Canvas ran with WebGL disabled to exercise the fallback. First pin means a map button passed browser hit testing. Ready means Wayline cleared its initial map-loading status at WebGL idle or when Canvas label tiles loaded. The full-index preload delayed that milestone by 0.16 s in WebGL and 0.04 s in Canvas.

**Next experiment.** Generate an overview index alongside the full regional catalog. Use it for ordinary pins at overview zooms and retain the full catalog for search, shared links, and higher zooms. The isolated experiment exercised only the opening map. Before shipping, test the transition between indexes, existing offline packs, and cold startup and memory on a physical midrange phone. A split by geography alone would still cover 20,314 of the region’s 28,309 records in the cells consulted for the initial mobile view.

The production WebGL chunk is about 310 kB gzipped, with a separate 557 kB worker before compression. A device trace could show how much worker startup and first paint contribute alongside the index transfer.

## Production checks

The TypeScript check and production build passed. Using the local MOTIS service, the browser opened walking directions, exported GPX, and parsed 97 track points. The first and last points matched the requested endpoints within 0.002 degrees. After downloading the regional pack and taking the browser offline, a reload reopened the shared Gleason Ridge record and served a PMTiles byte-range request with HTTP 206 and the expected archive signature.

On the online North America deployment, Chromium opened tile-sourced places in New York and Vancouver in both WebGL and Canvas after the regional catalog loaded. The regional catalog remained in use for Calgary-area place search and rich pins.
