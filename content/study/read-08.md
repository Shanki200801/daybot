---
id: read-08
track: read
title: Figma's horizontal sharding of Postgres
summary: By 2022 Figma's vertically partitioned Postgres databases were still hitting limits, because some single tables had grown to several terabytes. Rather than move to a NewSQL database, they built horizontal sharding on RDS Postgres. Its pieces are colocated table groups, hashed shard keys, logical sharding through views, and a Go query proxy called DBProxy.
question: Figma separated "logical sharding" from "physical sharding". What does each step do, and why does splitting them make a sharding rollout safer?
read: How Figma's databases team lived to tell the scale | https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/
read: The growing pains of database architecture (Figma's earlier vertical partitioning post) | https://www.figma.com/blog/how-figma-scaled-to-multiple-databases/
---

## The idea

Figma's database stack grew almost 100x between 2020 and 2024. In 2020 it ran one Postgres database on AWS's largest physical instance. By the end of 2022 it had caching, read replicas, and a dozen **vertically partitioned** databases, each holding a group of related tables.

Vertical partitioning ran out because **a single table is the smallest unit you can move**. Some tables had reached several terabytes and billions of rows. Postgres vacuums caused reliability problems, and the busiest tables were nearing the IOPS limits of Amazon RDS. The answer was **horizontal sharding**: splitting one table's rows across many databases.

Their goals: minimal application changes, transparent future scale-outs, no expensive backfills, incremental rollout with rollback, strong consistency, and reuse of their RDS Postgres expertise.

## How it works

**Why not a new database?** They evaluated CockroachDB, TiDB, Spanner and Vitess. Switching meant a risky migration between two data stores, giving up years of RDS Postgres expertise, and doing it with "only months of runway remaining." NoSQL would have meant rewriting most of the backend. So they built sharding themselves on RDS Postgres and deliberately supported a smaller feature set. For example, there are no atomic cross-shard transactions.

**Colos.** Tables that share a shard key and physical layout are grouped into a **colo** (colocation). Within a colo, joins and full transactions work as long as they stay within a single shard key value. This keeps application changes small.

**Shard keys.** Instead of backfilling one universal key, they reused keys the data already had: `UserID`, `FileID` and `OrgID`. Their ids were auto-incrementing or Snowflake-style timestamp-prefixed, so routing on the raw value would send all new rows to one shard. They route on a **hash of the shard key**. The cost is that range scans on shard keys become less efficient.

**Logical sharding before physical sharding.** This is the central idea.

- **Logical sharding** makes the application behave as if a table were sharded while the data still sits on one host. Each logical shard is a **Postgres view** selecting the rows whose hashed shard key falls in a range. Reads and writes go through these views. It rolls out by percentage and rolls back with a config change. Benchmarks showed minimal overhead "in most cases, and less than 10% in the worst cases."
- **Physical sharding** then copies data from one database to N, and switches the routing over, using failover machinery already proven during vertical partitioning.

**DBProxy.** This is a Go service between the application and PgBouncer. It contains a query engine:

- a **parser** that turns SQL into an AST,
- a **logical planner** that finds the query type and the logical shard ids it touches,
- a **physical planner** that maps logical shards to physical databases and rewrites the query.

A query containing the shard key goes to one shard. A query without it becomes a **scatter-gather**: fan out to every shard and merge the results. That is expensive for joins and aggregations, so they limited it.

**Choosing a query subset with shadow planning.** Rather than support all of SQL, they ran a **shadow planner** on live traffic, logging how each query would fare under candidate sharding schemes into their Snowflake data warehouse. That let them support a subset covering "the most common 90% of queries". All point and range-scan queries are allowed, and joins are allowed only within a colo on the shard key.

**Results.** The first horizontally sharded table shipped in September 2023, about nine months into the project. The physical failover caused about ten seconds of partial availability on primaries, none on replicas, and no latency or availability regressions afterwards.

## Costs and tradeoffs

- **Reduced SQL.** No cross-shard transactions, joins only within a colo on the shard key, and scatter-gather queries that are costly and need watching.
- **Hashing kills locality.** Range scans over shard keys can't be targeted at one shard.
- **Unsolved problems** at the time of writing: schema changes across shards, globally unique ids, atomic cross-shard transactions, distributed unique indexes, a sharding-aware ORM, and fully automated resharding.
- **Building it yourself.** They own DBProxy and its tooling, and plan to reassess NewSQL or managed options once they have more runway.

## Where real systems use it

- **Vitess** (MySQL, from YouTube) and **Citus** (Postgres) offer the same pattern as products: a routing proxy, a shard key, and colocated tables.
- **Instagram's** schema-per-logical-shard Postgres setup is a close cousin.
- **Shadow traffic**, testing a new path against production queries before relying on it, is a general migration technique.

## What interviewers probe

- **When to shard.** Exhaust vertical scaling, read replicas, caching and vertical partitioning first, and say what forced the move (single-table size, write IOPS, vacuum).
- **Choosing a shard key.** Pick a key that most queries filter on, such as tenant, user or document, with good cardinality and no hot spots. Hash it when ids are monotonic.
- **Cross-shard queries.** Explain scatter-gather cost, colocating related tables, and denormalising to avoid fan-out.
- **Buy or build.** NewSQL or Vitess or Citus versus in-house, weighed against runway, expertise and risk.

## Answer

**Logical sharding** changes how the application *addresses* the data without moving it. Each logical shard is a Postgres view over the rows whose hashed shard key falls in a range. DBProxy routes queries to those views, so the application gets exactly the sharded behaviour, including the query restrictions, while everything still lives on one database. It rolls out by percentage and rolls back with a config flag.

**Physical sharding** then actually moves rows from one database to N and points the shard topology at the new hosts through a failover.

Splitting them **isolates risk**. Query-compatibility bugs, routing errors and performance regressions from the view-based plans all surface in the logical phase, when rollback is instant and no data has moved. The physical phase then only has to solve data copying and failover, a narrower problem the team had already practised during vertical partitioning. Each step is small, measurable and reversible on its own.
