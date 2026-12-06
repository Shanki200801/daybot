---
id: read-02
track: read
title: Scaling Memcache at Facebook: leases, herds and invalidation
summary: Facebook turned plain memcached into a cache serving billions of requests per second in front of MySQL. The paper shows how leases stop stale sets and thundering herds, and how a commit-log tailer called mcsqueal keeps many cache clusters consistent.
question: Two web servers miss on the same key. One reads an old value from the database, a write then deletes the key, and the slow server finally sets its old value into the cache. How do Facebook's leases prevent this, and how does the same mechanism tame a thundering herd on a hot key?
read: Scaling Memcache at Facebook (NSDI 2013) | https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala
read: Paper PDF | https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf
---

## The idea

Facebook pages read far more than they write, and a single page can fetch hundreds of items. MySQL could not take that read load directly. The team put memcached in front of it and scaled from one cluster to many clusters to several geographic regions. The paper reports billions of requests per second and trillions of cached items.

The cache is a **demand-filled look-aside cache**:

- **Read:** ask memcache. On a miss, read the database and `set` the value into memcache.
- **Write:** update the database, then `delete` the key in memcache. They delete instead of updating because deletes are idempotent and safe to repeat.

The paper's real subject is everything that goes wrong with that pattern at scale.

## How it works

**Inside a cluster: latency.** Memcached servers never talk to each other, so the client on each web server does the hard work. Gets go over **UDP** straight to memcached, about 20% faster than TCP. Sets and deletes go over TCP through **mcrouter**, a proxy. To avoid **incast congestion**, where many replies hit a switch at once, clients cap outstanding requests with a **sliding window**, much like TCP congestion control.

**Leases: stale sets and thundering herds.** On a miss, memcached hands the client a **lease**, a 64-bit token bound to that key. The client must present the token when it sets the value. If a delete for that key arrived in the meantime, the token is invalidated and the set is rejected, so a slow reader cannot overwrite a newer state with old data.

The same tool handles **thundering herds**. A server issues a lease token for a given key at most **once every 10 seconds** by default. Other clients that miss during that window are told to wait briefly and retry, and by then the lease holder has usually filled the cache. On keys prone to herds, this dropped the peak database query rate from 17K/s to 1.3K/s. Clients that can tolerate it may instead get a recently deleted value marked as **stale** and carry on without waiting.

**Pools and Gutter.** Keys with very different access patterns are split into separate **pools** so they don't evict each other. When a memcached server stops responding, clients retry against **Gutter**, a small set of spare servers (about 1% of a cluster) whose entries expire quickly. A dead server's traffic doesn't fall straight onto the database.

**Regions and invalidation via mcsqueal.** A region has several **frontend clusters** (web servers plus memcache) sharing one **storage cluster** (MySQL). Each frontend cluster caches independently, so a write must invalidate the key everywhere. SQL statements that modify data carry the memcache keys to invalidate. An **mcsqueal** daemon on each database tails the commit log, extracts the deletes, and broadcasts them to every frontend cluster. Deletes are batched through mcrouter (18x more deletes per packet), and because the commit log is durable, lost invalidations can be replayed.

**Regional pools and cold clusters.** Large, rarely used items are kept once per region in a shared **regional pool**. A new **cold cluster** fills itself from a warm cluster instead of the database, reaching full capacity in hours rather than days.

**Across regions.** One region holds the master databases and others hold read replicas. After a user writes, a **remote marker** tells later reads in a replica region that local data may be stale, so they go to the master region until replication catches up.

## Costs and tradeoffs

- **Eventual consistency by design.** The system favours a mostly fresh cache over a strictly correct one. Leases, markers and hold-offs shrink the windows for stale reads but do not close them.
- **Memory against hit rate.** Replicating data across clusters wastes memory. Regional pools save memory but add a cross-cluster hop.
- **Operations dominate.** The authors' lessons include separating cache from storage so each scales on its own, and valuing monitoring and debugging features as much as raw performance.

## Where real systems use it

- **mcrouter** was later open-sourced. The look-aside pattern with "update the DB, delete the cache" is now the default advice for application caches.
- **Change-data-capture invalidation**, which tails the database log (Debezium, Maxwell and similar tools) and evicts or updates caches, is the same idea as mcsqueal.
- **Request coalescing** in Go's `singleflight`, CDN request collapsing and Discord's data services solves the same herd problem as leases.

## What interviewers probe

- **Why delete instead of update on write?** Deletes are idempotent, and racing updates can leave the cache holding the older value.
- **The stale-set race.** Walk through it, then fix it with leases or versioned compare-and-set.
- **Thundering herd on a hot key.** Name more than one fix: leases or locks, request coalescing, serving stale data, jittered TTLs and pre-warming.
- **Multi-cluster invalidation.** Tail the commit log rather than broadcasting deletes from app servers.
- **Read-your-writes across regions.** Use a marker or session stickiness that sends the writer's reads to the primary for a short window.

## Answer

**Stale set.** On a miss, memcached gives each client a **lease token** bound to that key. The client must present it when setting the value. The write path deletes the key after updating the database, and that delete **invalidates the outstanding lease**. When the slow client finally tries to set its old value, memcached sees an invalid token and rejects the set. The cache stays empty until someone reads the fresh value.

**Thundering herd.** Each server issues a lease for a given key at most **once every 10 seconds**. The first client to miss gets the token and goes to the database. Every other client that misses during that window is told to wait briefly and retry. By then the lease holder has usually filled the cache, so one request reaches the database instead of hundreds. Tolerant clients can take a stale value instead of waiting. In the paper this cut peak database queries on herd-prone keys from 17K/s to 1.3K/s.
