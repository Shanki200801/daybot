---
id: read-04
track: read
title: How Discord stores trillions of messages
summary: Discord's message store grew to 177 Cassandra nodes holding trillions of messages and suffered hot partitions, compaction backlogs and GC pauses. They added a Rust data-service layer with request coalescing, then migrated to ScyllaDB and ended up with 72 nodes and much lower tail latency.
question: A huge Discord server makes an announcement and thousands of clients fetch the same channel's latest messages at once. Explain why this hurt the Cassandra cluster, and how Discord's data services reduced the damage before the database migration.
read: How Discord Stores Trillions of Messages | https://discord.com/blog/how-discord-stores-trillions-of-messages
read: How Discord Stores Billions of Messages (the 2017 Cassandra post) | https://discord.com/blog/how-discord-stores-billions-of-messages
---

## The idea

In 2017 Discord stored billions of messages on 12 Cassandra nodes. By early 2022 the `cassandra-messages` cluster had **177 nodes** and **trillions** of messages. It had become high-toil. On-call engineers were paged often, and latency was unpredictable.

The post covers two moves. The first was a new layer between the API and the database that absorbs traffic spikes. The second was a migration of the messages cluster from Cassandra to **ScyllaDB**, done with little drama by building their own migrator.

## How it works

**The data model.** Messages are partitioned by `(channel_id, bucket)`, where a bucket is a static time window. All messages for one channel and time window live together and are replicated to three nodes by default. Message ids are **Snowflakes**, so they sort by time, and a channel's recent messages come from a single partition.

**What went wrong on Cassandra.**

- **Hot partitions.** A busy channel in a big server sends heavy traffic to one `(channel, bucket)` partition. Reads and writes used **quorum** consistency, so when that partition's nodes slowed down, every query touching those nodes slowed too, and the latency spread.
- **Compaction backlog.** Cassandra must merge SSTables in the background. When compaction fell behind, reads got more expensive and latency cascaded. Engineers ran a manual "gossip dance": take a node out of rotation, let it compact, put it back.
- **GC pauses.** The team spent a lot of time tuning JVM garbage collection to limit latency spikes.

**Why ScyllaDB.** It is Cassandra-compatible and written in C++, so there is no garbage collector. It uses a **shard-per-core** design that isolates workloads, and it offers faster repairs. Discord moved every other database to ScyllaDB first, by 2020. Messages waited until ScyllaDB improved reverse-order queries, which Discord needed.

**Data services in Rust.** Before migrating, Discord built thin Rust services between the API monolith and the database. They have roughly one gRPC endpoint per query and no business logic. Two features matter:

- **Request coalescing.** If many users ask for the same row at the same time, only one database query runs. The first request starts a worker task, and later requests subscribe to its result.
- **Consistent-hash routing.** Each request carries a routing key, the channel id for messages. All requests for one channel reach the same service instance, which makes coalescing far more effective.

This reduced traffic spikes but didn't eliminate hot partitions. It bought time for the migration.

**Storage topology.** Discord wanted the speed of locally attached SSDs and the durability of network-attached persistent disks. Their "super-disk" uses RAID to mirror data from local SSDs to a persistent disk, which gives them both.

**The migration.** The plan was to dual-write new data to both clusters and backfill history with ScyllaDB's Spark migrator, an estimated three months. Instead, they extended their Rust data-service library into a migrator in an afternoon. It read token ranges, checkpointed progress in local SQLite, and wrote into ScyllaDB. The new estimate was nine days, at up to **3.2 million messages per second**. The migrator stalled at 99.9999% because some token ranges held huge numbers of uncompacted tombstones. Compacting those ranges finished the job. They validated by sending a small share of reads to both databases and comparing results, then cut over in **May 2022**.

**Results.**

- Nodes: **177 → 72**, with about 9 TB of disk per node, up from an average of 4 TB.
- p99 for fetching historical messages: **40–125ms → 15ms**.
- p99 for inserting messages: **5–70ms → a steady 5ms**.

## Costs and tradeoffs

- **The data services are a new tier to run**, and the routing scheme concentrates a hot channel on one instance.
- **Coalescing helps reads, not writes.** Hot partitions still exist at the database. The layer just makes them less harmful.
- **The partition key is a deliberate tradeoff.** `(channel, bucket)` makes reads fast but sends all of one channel's traffic to one replica set.
- **Tombstones are a trap.** Deletes in LSM stores leave markers that slow reads and scans until compaction removes them.

## Where real systems use it

- **Request coalescing**, also called single-flight, appears in Go's `singleflight`, CDN request collapsing, and Facebook's memcache leases.
- **A data-access service in front of a database** is common at scale. It centralises query shapes, caching and routing.
- **Wide-column stores** (Cassandra, ScyllaDB, Bigtable, HBase) with an `(entity, time-bucket)` partition key are a standard design for chat, feeds and time series.
- **Shadow reads and dual writes** with result comparison are the usual way to migrate a live datastore safely.

## What interviewers probe

- **Designing chat message storage.** Choose the partition key (channel plus time bucket), sort messages by a time-ordered id, and paginate backwards by id.
- **Why bucket by time?** It bounds partition size. Without buckets, an old busy channel grows into one enormous partition.
- **Hot keys.** Offer several fixes: coalescing, caching, read replicas, splitting the key with salting or more buckets, and admission control.
- **Live migration plan.** Dual-write, backfill with checkpoints, shadow-read and compare, cut over, keep rollback.

## Answer

Messages for one channel and time bucket live in one Cassandra partition on one set of replicas. When thousands of clients load the same channel at once, all those reads hit the same few nodes: a **hot partition**. Reads used **quorum** consistency, so the slow replicas held up every query that touched them, including queries for other channels on the same nodes. Latency spread across the cluster, made worse by compaction backlog and GC pauses.

Discord put **Rust data services** between the API and the database. Requests are routed by **consistent hashing on channel id**, so every request for that channel lands on the same service instance. That instance does **request coalescing**: the first request starts one database query, and every concurrent identical request subscribes to that query's result instead of issuing its own. Thousands of reads collapse into roughly one, which smooths the spikes. It doesn't remove hot partitions entirely, but it bought time to migrate to ScyllaDB.
