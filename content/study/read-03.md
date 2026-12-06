---
id: read-03
track: read
title: The Log: real-time data's unifying abstraction (Jay Kreps)
summary: Jay Kreps argues that an append-only, totally ordered log sits at the heart of databases, replication, data integration and stream processing. The essay explains why LinkedIn built Kafka as a central log that every system writes to and reads from.
question: Using Kreps's arguments, explain why a company with 10 data systems should move from point-to-point pipelines to a central log, and what guarantee a Kafka-style log gives (and does not give) about ordering.
read: The Log: What every software engineer should know about real-time data's unifying abstraction | https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying
read: Archived copy (Wayback Machine, June 2026) | https://web.archive.org/web/20260612105408/https://engineering.linkedin.com/distributed-systems/log-what-every-software-engineer-should-know-about-real-time-datas-unifying
---

## The idea

Jay Kreps wrote this essay in December 2013, after years of helping LinkedIn move from one central database to a set of specialised distributed systems such as search, a social graph, key-value stores and Hadoop. His observation was that many of these systems shared one simple idea at their core: **the log**.

He doesn't mean the text files applications print. He means "an append-only, totally-ordered sequence of records ordered by time". Each record's sequential entry number acts as a logical timestamp. The essay has four parts: what a log is, data integration, stream processing, and system design.

## How it works

**Part one: logs in databases and distributed systems.** Databases already use logs (write-ahead logs, commit logs) to make writes atomic and to replicate. Kreps generalises this with the **State Machine Replication Principle**: "If two identical, deterministic processes begin in the same state and get the same inputs in the same order, they will produce the same output and end in the same state." So the hard problem of keeping replicas in sync reduces to agreeing on an ordered log of inputs.

In the **active-active** model, every replica processes the log of incoming requests. In the **primary-backup** model, one leader processes requests and logs the resulting state changes, which followers apply.

**Tables and events are dual.** A log of changes is like a bank's list of credits and debits, and a table is like the current balances. Replay the log and you get the table. Capture a table's changes and you get a log.

**Part two: data integration.** Kreps defines data integration as making all of an organisation's data available in all its services and systems. Two trends make it harder: the flood of **event data** (clicks, activity, machine metrics) and the growing number of **specialised data systems**. Wiring every source to every destination approaches **O(N²) pipelines**.

His recipe is to put all the organisation's data into a central log that every consumer subscribes to. Each new system then needs one integration, not N. Consumers read at their own pace, so a real-time index and a nightly Hadoop load can share the same feed. He also argues that data cleanup belongs with the producer, not in a downstream ETL team.

**Kafka.** LinkedIn built Kafka to combine messaging with the database log concept. To scale it:

- **Partition the log.** Each partition is totally ordered, but there is no global order across partitions. Writers usually partition by key, such as user id, and throughput scales with cluster size.
- **Replicate each partition**, with one leader and failover to a replica.
- **Batch everything**, and keep one binary format in memory, on disk and on the wire so data can move with zero copies.

**Part three: stream processing.** "Log" is another word for "stream". A stream processor reads logs and writes new logs, which builds a **data flow graph** of derived feeds. Stateful jobs such as counts, windows and joins keep local state and can log their own state changes, so they recover by replay.

**Log compaction.** You can't keep every change forever. For event data, Kafka keeps a time or size window. For **keyed data**, it can compact the log down to the latest value per key. That is still enough to rebuild the current state, though no longer every past state.

**Part four: system building.** If you squint, an organisation's data systems look like one big database: Redis, search and Hive tables are indexes, and stream processors are triggers and materialised views. Kreps sketches systems split into **a log and a serving layer**. Writes go to the log, and serving nodes subscribe and build whatever index they need. Infrastructure could be **unbundled** this way into composable services.

## Costs and tradeoffs

- **No global order.** Ordering is per partition. Kreps says this is rarely a real limitation, but you must pick partition keys so related events stay together.
- **Retention is finite.** Compaction keeps the latest state, not full history, and time-windowed topics drop old events.
- **Eventual consistency for derived systems.** Indexes built from the log lag behind it, and every consumer must handle replay and duplicates.
- **Producers have to care.** Schemas and clean data become the publisher's job.

## Where real systems use it

- **Apache Kafka**, and Amazon Kinesis, which Kreps notes is very similar right down to partitioning.
- **Change data capture** into Kafka feeds search indexes, caches and warehouses from one source of truth.
- **Event sourcing and CQRS** apply "tables and events are dual" inside applications.
- **Stream processors** such as Samza, Flink and Kafka Streams are built on partitioned, replayable logs.

## What interviewers probe

- **Why a queue or log between services?** Decoupling, buffering, replay, and many independent consumers.
- **Ordering.** Ordering holds only within a partition, so choose the key (order id, user id) to keep causally related events together.
- **Delivery semantics.** Consumers track offsets, so after a crash they reprocess. Make handlers idempotent.
- **Rebuilding a read model.** Replay a compacted topic to repopulate a cache or search index.

## Answer

With 10 systems that each feed several others, point-to-point integration grows toward **O(N²)** custom pipelines. A central log changes that. Every source publishes its changes once, and every destination subscribes once, so the integration work becomes O(N). Consumers read at their own pace, so batch and real-time consumers share one feed, and a new consumer can replay history to bootstrap. Because the log is ordered, every subscriber applies changes in the same order. By the state machine replication principle, deterministic consumers then converge on the same state.

The guarantee is **per partition**. Each partition is a totally ordered, replicated log, and appends from one producer to one partition stay in order. There is **no global order across partitions**. To keep related events ordered, partition by a key such as user id. Consumers must also tolerate lag and replays.
