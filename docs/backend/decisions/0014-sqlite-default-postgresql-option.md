# SQLite by default, PostgreSQL as an option for bigger servers

**Decided:** 18 December 2026. **Status:** in force. Replaces [0006](0006-sqlite-now-postgresql-later.md).

## Context

[0006](0006-sqlite-now-postgresql-later.md) planned one move from SQLite to PostgreSQL once Wayline had a bigger server. Wayline is now federated ([0012](0012-federation.md)): many people run their own server, and most of those are small. A move for everyone would put a database server on hosts that don't need one.

## Decision

SQLite stays the default for every server, and the one most people use. PostgreSQL becomes an option that a server's operator can choose, for a big public server with many accounts and reviews, or one that runs several copies of the server at once and so needs more than one machine writing. When the option is built is left for later. Until then, new server queries stay portable between the two: sqlx, SQL that both databases accept, and storage behind store traits, as [extending the server](../extending.md) already asks.

## Alternatives

- Move every server to PostgreSQL once Wayline has a bigger server, as 0006 planned.
- SQLite only, with [rqlite](https://github.com/rqlite/rqlite) or replication tools for servers that outgrow one writer ([many small servers](../many-servers.md)).

## Cost

Two storage implementations to keep working, tested against both databases once the option exists. The portable-SQL rule keeps the second one small.

More: [the comparison](../options.md#storage).
