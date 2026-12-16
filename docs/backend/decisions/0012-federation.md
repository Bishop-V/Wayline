# Wayline as a federated system

**Decided:** 16 December 2026. **Status:** in force.

## Context

Anyone should be able to run a Wayline server for their area, and the apps should find and use it.

## Decision

Each server has a domain as its id and describes itself at `/.well-known/wayline-server`: its kind (region or overlay), area, modules and each module's area. Apps combine answers from several servers. A discovery standard for any app, not only Wayline, is a future plan, waiting on how accounts will work.

## Alternatives

One central server; a shared discovery standard now.

## Cost

Apps must handle servers they don't know, and the web app's Content Security Policy needs a decision before it calls them.

More: [the plan](../federation.md).
