---
id: dsa-11
track: dsa
title: Probabilistic structures: Bloom filters and HyperLogLog
summary: A Bloom filter answers "definitely not present" or "probably present" in a few bits per key. HyperLogLog estimates the number of distinct items in a stream to within about 1% using a few kilobytes. Both trade a small, tunable error for huge memory savings.
question: Why can a Bloom filter return false positives but never false negatives, and how big should it be for 10 million keys at a 1% false-positive rate?
read: Bloom filter (Wikipedia) | https://en.wikipedia.org/wiki/Bloom_filter
read: HyperLogLog (Wikipedia) | https://en.wikipedia.org/wiki/HyperLogLog
---

## The idea

Exact membership or exact distinct counts need memory proportional to the data. Hash sets store every key. If you can tolerate a bounded error, you can store a lossy **sketch** instead.

**Reach for a Bloom filter when:**
- you want to avoid an expensive lookup (disk, network, database) for keys that are almost certainly absent
- false positives cost a wasted lookup, while false negatives would be unacceptable
- the set is mostly append-only

**Reach for HyperLogLog when:**
- you need approximate `COUNT(DISTINCT x)` over huge or streaming data: unique visitors, unique IPs, cardinality per key
- you need to *merge* counts across shards or time windows

## How it works

**Bloom filter:** a bit array of `m` bits and `k` hash functions.
- `add(x)` sets the `k` bits `h1(x) … hk(x)`.
- `might_contain(x)` checks that all `k` bits are set.

Bits are never cleared, so an added key always finds its bits set: there are **no false negatives**. Other keys can collectively set all of x's bits, which causes **false positives**.

- The false-positive rate after `n` inserts is about `p ≈ (1 − e^(−kn/m))^k`.
- The optimal number of hashes is `k = (m/n) ln 2`.
- The memory needed is `m/n = −ln p / (ln 2)² ≈ 1.44 log2(1/p)` bits per key: about **9.6 bits per key at 1%**, plus about 4.8 bits for each further 10× reduction.
- Both operations are O(k), independent of n.

```python
import hashlib, math

class BloomFilter:
    def __init__(self, n, fp_rate):
        self.m = math.ceil(-n * math.log(fp_rate) / math.log(2) ** 2)
        self.k = max(1, round(self.m / n * math.log(2)))
        self.bits = bytearray((self.m + 7) // 8)

    def _positions(self, item):
        d = hashlib.sha256(item.encode()).digest()
        h1 = int.from_bytes(d[:8], "big")
        h2 = int.from_bytes(d[8:16], "big") | 1
        return [(h1 + i * h2) % self.m for i in range(self.k)]   # double hashing

    def add(self, item):
        for p in self._positions(item):
            self.bits[p // 8] |= 1 << (p % 8)

    def might_contain(self, item):
        return all(self.bits[p // 8] >> (p % 8) & 1 for p in self._positions(item))
```

Deriving `k` positions from two hashes (Kirsch–Mitzenmacher) keeps the false-positive rate and saves hashing.

**HyperLogLog:**
1. Hash each item.
2. Use the first `p` bits to pick one of `m = 2^p` registers.
3. In each register, keep the maximum "position of the first 1-bit" seen in the remaining bits. A run of r leading zeros is about a 1-in-2^r event, so long runs imply many distinct items.
4. Combine the registers with a bias-corrected **harmonic mean**.

The standard error is about **1.04/√m**. Adding is O(1). Two HLLs with the same `p` **merge** by taking the max of each register, which gives the sketch of the union. HyperLogLog++ (Google, 2013) adds a 64-bit hash, better small-range correction and a sparse encoding for small sets.

## Costs and tradeoffs

- **Bloom: no deletes.** Clearing a bit could erase other keys. Counting Bloom filters (small counters per slot) or **cuckoo filters** support deletion.
- **Bloom: fixed capacity.** Inserting well past `n` drives the false-positive rate towards 1. Size for growth, rebuild, or use a scalable Bloom filter that chains filters.
- **Bloom union** is a bitwise OR, if `m` and the hashes match. Intersection is only approximate.
- **HLL** gives counts, not membership, and no item list. Intersections via inclusion–exclusion are noisy when the overlap is small.

## Where real systems use it

- **RocksDB and LevelDB** store a Bloom filter per SST file, so a point lookup skips files that can't contain the key. This is the main reason LSM reads stay fast.
- **Cassandra** keeps a Bloom filter per SSTable, tuned with `bloom_filter_fp_chance`. HBase does the same per HFile.
- **Postgres** ships a `bloom` index extension for equality queries over many columns.
- **Akamai** used Bloom filters to avoid caching "one-hit wonders".
- **Redis** has `PFADD`, `PFCOUNT` and `PFMERGE`. Each HyperLogLog uses at most 12 KB (16,384 registers) for a 0.81% standard error.
- **BigQuery** (`APPROX_COUNT_DISTINCT`, `HLL_COUNT.*`) and **Trino/Presto** (`approx_distinct`) use HLL variants.

## What interviewers probe

- "Which error is possible, and why?" False positives only.
- "Size it for N keys at P%." Use `m ≈ 1.44 log2(1/p)` bits per key and `k ≈ 0.7 m/n`.
- "What if you exceed capacity?" The false-positive rate climbs. Rebuild or chain filters.
- "Delete support?" Counting Bloom filters or cuckoo filters.
- "Unique visitors per day *and* per week?" Store a daily HLL and merge seven of them, with no re-scan.

## Answer

Adding a key sets its k bit positions to 1, and nothing ever sets a bit back to 0. A later query for that key checks the same k positions, finds them all set, and answers "maybe present". A key that was added can never be reported absent, so there are no false negatives. A key that was never added can still find all k of its positions set by other keys, which is a false positive. The probability of that rises as the array fills: `p ≈ (1 − e^(−kn/m))^k`.

Sizing for n = 10M and p = 0.01:
- `m = −n ln p / (ln 2)² ≈ 9.59 bits/key × 10M ≈ 96M bits`, about 12 MB
- `k = (m/n) ln 2 ≈ 9.59 × 0.693 ≈ 6.6`, so use **7 hash functions**

A hash set of the same keys would take hundreds of megabytes.
