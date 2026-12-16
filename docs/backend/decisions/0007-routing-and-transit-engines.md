# Valhalla for streets and MOTIS for transit, behind traits

**Decided:** 14 December 2026. **Status:** in force.

## Context

Both engines are already in use and work well.

## Decision

Keep Valhalla for street routing and travel time areas, and MOTIS for transit, each in its own process behind a trait in the server.

## Alternatives

OSRM and GraphHopper for streets; OpenTripPlanner or our own router for transit.

## Cost

Two more processes to run. The traits allow a second engine later.

More: [the comparison](../options.md#street-routing-engine).
