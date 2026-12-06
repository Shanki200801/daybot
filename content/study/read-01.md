---
id: read-01
track: read
title: Amazon Dynamo: the always-writeable key-value store
summary: Amazon built Dynamo so the shopping cart would accept writes even while servers and networks failed. It combines consistent hashing, sloppy quorums, hinted handoff, vector clocks and Merkle trees, and most leaderless databases since descend from it.
question: Dynamo is configured with N=3, R=2, W=2. A network partition cuts off two of a key's three home replicas, and a client writes during the partition. Walk through what happens to that write, and what a later read may see once the partition heals.
read: Dynamo: Amazon's Highly Available Key-value Store (SOSP 2007) | https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf
read: Werner Vogels, Amazon's Dynamo (blog post introducing the paper) | https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html
---

## The idea

Amazon's platform is hundreds of services, and a single page can call over 150 of them. Some, the shopping cart above all, could not afford to reject a write: "add to cart" has to land even while a disk dies or a rack drops off the network.

Dynamo is the internal key-value store Amazon built for this. Its design goal is to be **"always writeable"**. To get there it gives up strong consistency and accepts that the same key can briefly have several conflicting versions. The work of resolving those conflicts moves from write time to read time.

Two other goals shaped it. One was **tail latency**: SLAs are measured at the 99.9th percentile, for example a response within 300ms for 99.9% of requests. The other was **no central coordinator**: every node is equal, and nodes can be added without manual repartitioning.

## How it works

**Partitioning with consistent hashing.** Keys are hashed onto a ring. Each node owns positions on the ring and stores the keys between it and its predecessor. Adding or removing a node only affects its neighbours. Dynamo gives each physical node many **virtual nodes** (tokens), so a failed node's load spreads across many peers, and a bigger machine can take more tokens.

**Replication and the preference list.** Each key is stored on N nodes: the coordinator plus the next distinct physical nodes clockwise. This list is the **preference list**, and it holds more than N entries so there are fallbacks.

**Tunable quorums.** A write must be acknowledged by W nodes and a read must hear from R nodes. When R + W > N, read and write sets overlap. A common configuration is **(N, R, W) = (3, 2, 2)**. Lowering W makes writes faster and more available. Lowering R does the same for reads.

**Sloppy quorum and hinted handoff.** A strict quorum would fail writes when home replicas are down. Dynamo instead writes to the **first N healthy nodes** in the preference list. If node A is down, its replica goes to node D with a hint saying "this belongs to A". D keeps it in a separate local store and hands it back when A recovers.

**Versioning with vector clocks.** Each version carries a vector clock, a list of (node, counter) pairs. If one clock descends from another, the older version can be dropped. If neither descends from the other, the versions are concurrent and both are kept. A read returns all concurrent versions with a context, and the client merges them. The shopping cart merges by union, so an "add" is never lost, but **deleted items can resurface**. To bound clock size, the oldest pair is dropped once the clock passes a threshold (the paper suggests 10).

**Read repair and anti-entropy.** When a read sees a stale replica, the coordinator writes the newest version back to it. For replicas that drift further, each node keeps a **Merkle tree** per key range. Replicas compare hashes from the root down, descending only into branches that differ, so they find divergent keys without shipping all the data.

**Gossip membership.** Nodes gossip ring membership and token ownership. A few **seed** nodes known to everyone keep the ring from splitting into separate logical views.

## Costs and tradeoffs

- **Application complexity.** Clients must handle multiple versions and write merge logic. Teams that don't want this fall back to last-write-wins, which silently drops concurrent updates.
- **No strong consistency.** Sloppy quorums mean R + W > N does not guarantee you read your latest write. The overlapping nodes may be stand-ins.
- **Durability against latency.** Buffering writes in memory cut 99.9th percentile latency about 5x at peak but risks losing writes on a crash. One of the N replicas does a durable write to compensate.
- **In practice, conflicts were rare.** Over 24 hours of shopping-cart traffic, 99.94% of requests saw exactly one version.

## Where real systems use it

- **Apache Cassandra** took Dynamo's ring, gossip, tunable consistency, hinted handoff and Merkle-tree repair, and combined them with Bigtable's data model. It uses last-write-wins timestamps rather than vector clocks.
- **Riak** is the closest open-source copy, including vector clocks (later dotted version vectors) and sibling values.
- **Amazon DynamoDB** shares the name and lessons but is a different managed system with a leader per partition and an optional strongly consistent read.

## What interviewers probe

- **"Design a highly available key-value store."** This is Dynamo. Walk through ring, replication, quorum, conflict handling, repair and membership in that order.
- **Quorum arithmetic.** Explain R + W > N, what (3,2,2) buys you, and why R=1/W=1 is fast but weak.
- **Why virtual nodes?** For even load, smooth rebalancing, and room for different machine sizes.
- **Conflict resolution choices.** Compare last-write-wins, vector clocks with client merge, and CRDTs.

## Answer

With N=3, the key's preference list starts with three home nodes, say A, B and C, followed by fallbacks D, E and so on. Suppose the partition leaves only A reachable from the coordinator. A strict quorum would fail the write, because W=2 needs two home replicas. Dynamo uses a **sloppy quorum**: it writes to the first three *healthy* nodes in the preference list, which are A, D and E. D and E store the replica with a **hint** naming B and C as the intended owners. Two acks arrive, W=2 is met, and the write succeeds.

A client on the other side may write the same key through B and C, giving two versions whose **vector clocks** are concurrent.

After the partition heals, D and E use **hinted handoff** to deliver their copies to B and C, and **read repair** and **Merkle-tree anti-entropy** bring replicas into agreement. A read with R=2 may return both concurrent versions with a context. The client merges them (a union, for a cart) and writes the result back, which supersedes both.
