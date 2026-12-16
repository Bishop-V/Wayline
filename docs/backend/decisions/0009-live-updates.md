# WebSocket and snapshot endpoints for live data

**Decided:** 14 December 2026. **Status:** in force.

## Context

Vehicles, departures and alerts change every few seconds, and polling is wasteful.

## Decision

One WebSocket carries what a client subscribed to, with snapshot endpoints for the first paint and for clients that can't keep a socket.

## Alternatives

Server-sent events, polling.

## Cost

Some proxies block WebSockets; server-sent events are the fallback.

More: [the comparison](../options.md#live-updates-to-clients).
