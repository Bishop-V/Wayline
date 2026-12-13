# Copilot instructions

Read and follow [AGENTS.md](../AGENTS.md) at the repository root before making any changes. It is the single source of truth for Wayline's codebase and contributor rules.

## Quick checklist

- **Any city:** no single-city (e.g. Calgary) data, bounds, or defaults in shared code; city-specific config belongs only in `config/region.json`.
- **Google Maps reference:** read the matching page in `docs/google-maps/` first and update it in the same PR when matching or deciding not to match a behaviour.
- **No Google names, assets, or OSM copying:** use Lucide icons (or matching style), never copy Google's text/icons/colours/images, and never copy Google Maps facts into OpenStreetMap.
- **Map labels must never overlap.**
- **Verify changes:** run `npm run check`, `npm test`, and `npm run build` for web changes (and `./gradlew --stacktrace :core:test :app:assembleDebug :app:lintDebug` inside `android/` for Android changes).
- **Server updates:** document any post-pull server steps in `docs/migration.md`.
