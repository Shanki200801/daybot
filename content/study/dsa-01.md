---
id: dsa-01
track: dsa
title: Hash maps: hashing, collisions, load factor and resizing
summary: A hash map turns a key into an array index, so lookups are O(1) on average. That O(1) is an expected bound that relies on a good hash function and a bounded load factor, and resizing makes inserts O(1) only amortised.
question: A hash map doubles its table whenever the load factor passes 0.75. Why is insert still O(1) amortised, and what can make a single lookup O(n)?
read: Hash table (Wikipedia) | https://en.wikipedia.org/wiki/Hash_table
read: java.util.HashMap (Java 21 API docs) | https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/HashMap.html
---

## The idea

A hash map stores key-value pairs in an array of `m` slots ("buckets"). A hash function turns the key into an integer, and `hash(key) mod m` picks the slot. If the hash spreads keys evenly, each slot holds about `n/m` entries, so finding a key means checking a constant number of entries.

**Reach for a hash map when you:**
- need "have I seen this?" or "how many times?" in O(1)
- trade memory for time, for example turning an O(n²) pair search into O(n) (Two Sum)
- need to index by something other than position, such as a prefix sum, a sorted signature or a coordinate

## How it works

**Collisions** are certain, by the pigeonhole principle, so every design must handle them:
- **Separate chaining**: each bucket holds a list. Java's `HashMap` does this, and since Java 8 it converts a bucket into a red-black tree once the bucket grows past 8 entries and the table has at least 64 slots (a smaller table is resized instead). That caps the worst case at O(log n) per bucket.
- **Open addressing**: all entries live in the array itself. On a collision you probe other slots (linear, quadratic or pseudo-random). CPython's `dict`, Rust's `HashMap` (SwissTable) and Go maps since Go 1.24 work this way. Deletion needs **tombstones**, because emptying a slot would break the probe chain for keys stored after it.

**Load factor** `α = n/m` is the knob. With chaining, a successful lookup scans about `1 + α/2` entries on average. With linear probing, an unsuccessful lookup costs about `½(1 + 1/(1−α)²)` probes, which blows up as `α` approaches 1. That is why open-addressing tables resize early: CPython's `dict` grows at two-thirds full. Java's chained `HashMap` also resizes early, at a default load factor of 0.75.

**Resizing** allocates a bigger array, usually double the size, and rehashes every entry: one O(n) step. Because capacity grows geometrically, the total copying across n inserts is at most `n + n/2 + n/4 + … < 2n`, so each insert is **O(1) amortised**. A single insert can still take O(n).

The common pattern of a running prefix sum plus a hash map:

```python
def subarray_sum(nums, k):
    """Count subarrays summing to k (works with negatives)."""
    seen = {0: 1}          # prefix sum -> how many times seen
    total = count = 0
    for x in nums:
        total += x
        count += seen.get(total - k, 0)
        seen[total] = seen.get(total, 0) + 1
    return count
```

## Costs and tradeoffs

- **Expected, not guaranteed.** O(1) assumes keys hash uniformly. If every key lands in one bucket, a chained table degrades to O(n) per operation, or O(log n) with Java's treeified buckets.
- **Hash flooding.** An attacker who knows your hash function can send keys that all collide, so each request costs O(n²) CPU. Hash-flooding attacks against web frameworks were demonstrated in 2011. The fix is a keyed, randomised hash: Python uses SipHash for `str` and `bytes` (PEP 456), with a seed chosen per process, and Rust's default hasher is also SipHash-based.
- **Latency spikes.** A resize stalls one operation. Redis avoids this with **incremental rehashing**: it keeps two tables and moves a few buckets on each command.
- **Memory.** Empty slots are the price of a low load factor.
- **No order.** You get no range queries and no "next key". Use a balanced tree or skip list for those.

**Pitfalls:** mutable keys, such as a list in Python or an object whose `hashCode` changes after insertion; overriding `equals` without `hashCode` in Java; assuming iteration order; and using floats as keys when the values are computed.

**Practice:** Two Sum, Group Anagrams, Subarray Sum Equals K, Longest Consecutive Sequence, Design HashMap.

## Where real systems use it

- CPython uses `dict` for objects, modules and keyword arguments, so it is heavily tuned.
- Redis's keyspace is a hash table with incremental rehashing.
- Postgres and most query engines run **hash joins**: build a hash table on the smaller input, then probe it with the larger.

## What interviewers probe

- "Why is it *expected* O(1)?" Name the uniform-hashing assumption and the worst case.
- "What happens on resize?" O(n) rehash, O(1) amortised, and incremental rehashing as the low-latency alternative.
- "Chaining or open addressing?" Open addressing is cache-friendly, but it needs tombstones and a lower load factor.
- "Implement one." An array of lists, hash mod capacity, double past 0.75.
- "Can you make it thread-safe?" One global lock is simplest. Java's `ConcurrentHashMap` uses per-bin locking and CAS instead.

## Answer

Doubling means a resize that copies n entries happens only after about n/2 cheap inserts since the previous one. Across n inserts the total copying is bounded by a geometric series under 2n, so the average cost per insert is O(1). That is amortised O(1), even though the insert that triggers a resize costs O(n).

A single lookup becomes O(n) when many keys collide into the same bucket or probe sequence. This happens with a poor hash function, with keys that share a pattern the hash fails to mix, or with an attacker crafting collisions (hash flooding). O(1) is therefore an *expected* bound under the assumption of uniform hashing. Defences are keyed, randomised hashes such as SipHash, and tree-shaped buckets, as in Java 8+, which cap a bad bucket at O(log n).
