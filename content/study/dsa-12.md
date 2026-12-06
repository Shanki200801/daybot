---
id: dsa-12
track: dsa
title: Storage engines: B-trees vs LSM trees and read, write and space amplification
summary: B-trees update fixed-size pages in place and give fast, predictable reads. LSM trees buffer writes in memory and flush immutable sorted files that background compaction merges. The choice is a tradeoff between read, write and space amplification.
question: Why do LSM trees usually win on write-heavy workloads and B-trees on read-heavy ones? Explain it in terms of read, write and space amplification.
read: Log-structured merge-tree (Wikipedia) | https://en.wikipedia.org/wiki/Log-structured_merge-tree
read: B-Tree Indexes (PostgreSQL docs) | https://www.postgresql.org/docs/current/btree.html
---

## The idea

An on-disk index must find key K without a full scan and survive crashes. Two designs dominate:
- **B-tree** (in practice a B+tree): a balanced tree of fixed-size pages, updated **in place**.
- **LSM tree** (log-structured merge-tree): writes go to memory, are flushed as **immutable** sorted files, and are merged in the background.

Judge them on three costs:
- **Write amplification:** bytes written to disk per byte of user data.
- **Read amplification:** disk reads (or files probed) per query.
- **Space amplification:** bytes on disk per byte of live data.

The RUM conjecture (Athanassoulis et al., 2016) says you can optimise two of read, update and memory overhead at the expense of the third.

## How it works

**B+tree:**
- Pages are 8 KB in Postgres and 16 KB by default in InnoDB. Internal pages hold separator keys and child pointers, and leaves hold the keys (plus rows, in a clustered index) and link to their siblings for range scans.
- Fanout is in the hundreds, so a billion keys fit in about 3–4 levels, and the top levels stay cached.
- A point lookup is O(log_B N) page reads, usually one or two real I/Os.
- A write finds the leaf, modifies it, and **splits** it when full. Crash safety comes from a write-ahead log: the change is logged first, and the dirty page is written back later.
- **Write amplification:** changing a 100-byte row eventually rewrites an 8–16 KB page, plus the WAL record. Postgres also writes a full-page image the first time a page changes after each checkpoint.
- **Space amplification:** pages after random inserts average about 69% full (ln 2), and deleted space fragments.

**LSM tree:**
- A write is appended to a WAL, then inserted into an in-memory **memtable** (a skip list in RocksDB). This is sequential I/O, so writes are very fast.
- A full memtable is flushed as a sorted, immutable **SSTable** file.
- **Compaction** merges SSTables, dropping overwritten values and **tombstones** (delete markers). With **leveled** compaction (RocksDB's default) each level is about 10× larger than the one above, and the files within a level don't overlap. With **size-tiered** compaction (Cassandra's default) similar-sized files are merged together.
- A read checks the memtable, then each level from newest to oldest. Per-file **Bloom filters** skip files that can't hold the key, and a range scan merges iterators across all levels.

## Costs and tradeoffs

- **Writes:** an LSM turns random writes into sequential ones and batches them. Leveled compaction still rewrites data once per level, with write amplification often in the tens. Size-tiered compaction has lower write amplification, but it can temporarily need about 2× the disk space and leaves more overlapping files to read. A B-tree pays a page-sized random write per small change.
- **Reads:** a B-tree has one path and predictable latency. An LSM may probe several levels. Bloom filters make point lookups close to one I/O, but range scans and misses on filters still cost more, and **compaction debt** causes latency spikes.
- **Space:** leveled LSMs are compact (about 1.1× overhead) and compress well because the files are immutable. Size-tiered LSMs and fragmented B-trees use more space.
- **Deletes:** in an LSM, deletes are writes (tombstones). Queue-like workloads on Cassandra pile them up and slow reads.

## Where real systems use it

- **B-trees:** Postgres indexes; MySQL InnoDB, where the table itself is a B+tree clustered on the primary key; SQLite; and MongoDB's WiredTiger engine, which uses B-trees for collections and indexes.
- **LSM trees:** RocksDB, which also powers MyRocks at Meta and TiKV; LevelDB; Cassandra and ScyllaDB; HBase, following Bigtable's design; and CockroachDB, through Pebble, its RocksDB-inspired Go engine.
- Cassandra exposes compaction strategy as a key tuning knob: STCS, LCS, and TWCS for time series.

## What interviewers probe

- "Why are LSM writes fast?" Sequential appends, batching, and no read before a blind write.
- "How do LSM reads avoid touching every file?" Bloom filters, fence pointers or index blocks, and leveled non-overlapping files.
- "What goes wrong with compaction?" Write amplification, I/O contention, write stalls when it falls behind, tombstone buildup.
- "Which would you pick for metrics ingestion vs an OLTP orders table?" LSM for heavy appends; a B-tree for read-mostly data with range queries and predictable latency.
- "Why are B-tree nodes so wide?" Page-sized nodes minimise height, and so I/Os per lookup.

## Answer

A **B-tree** updates pages in place. Each small write dirties a whole 8–16 KB page and writes WAL, which is high write amplification for small random updates and turns into random I/O. In exchange, a lookup follows one path of 3–4 mostly cached pages: low read amplification, predictable latency. Space amplification is moderate, because pages run about 70% full and fragment.

An **LSM tree** buffers writes in a memtable and flushes them sequentially as immutable sorted files, so ingest is cheap and sequential. It pays later: compaction rewrites the same data at each level, giving write amplification in the tens with leveled compaction, though that I/O is sequential and batched. Reads may have to consult the memtable and several levels, so read amplification is higher, softened by per-file Bloom filters for point lookups but not for range scans. Space amplification is low with leveled compaction, higher with size-tiered.

So LSMs suit write-heavy, append-mostly workloads, and B-trees suit read-heavy, range-query-heavy workloads that need steady latency.
