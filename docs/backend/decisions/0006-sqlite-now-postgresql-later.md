# SQLite now, PostgreSQL with PostGIS on a bigger server

**Decided:** 14 December 2026. **Status:** replaced by [0014](0014-sqlite-default-postgresql-option.md) on 18 December 2026: SQLite stays the default, and PostgreSQL becomes an option for bigger servers rather than a move for everyone.

## Context

Accounts already use SQLite, and today's host is small.

## Decision

SQLite while Wayline runs on today's server, through sqlx with SQL that PostgreSQL also accepts, behind store traits. Move to PostgreSQL with PostGIS once Wayline has a bigger server.

## Alternatives

PostgreSQL from the start.

## Cost

One writer per file and one writing machine until the move. The SQL rule keeps the move small.

More: [the comparison](../options.md#storage).
