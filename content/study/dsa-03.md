---
id: dsa-03
track: dsa
title: Heaps: top-k, k-way merge and running median
summary: A binary heap gives you the minimum or maximum in O(1) and lets you insert or remove in O(log n). Three interview patterns follow from that: keep the k best items, merge k sorted streams, and keep two halves balanced for a running median.
question: How do you find the k largest values in a stream of n numbers, why use a min-heap rather than a max-heap, and what are the time and space costs?
read: Binary heap (Wikipedia) | https://en.wikipedia.org/wiki/Binary_heap
read: heapq: Heap queue algorithm (Python docs) | https://docs.python.org/3/library/heapq.html
---

## The idea

A binary heap is a complete binary tree stored in an array. Each parent is less than or equal to its children (a min-heap). The children of index `i` are at `2i+1` and `2i+2`. The heap is only *partially* ordered, so it is not sorted, but the root is always the extreme value.

**Reach for a heap when:**
- you repeatedly need the current smallest or largest item while items keep arriving
- the question says "k largest", "k closest", "k most frequent" or "kth"
- you are merging several sorted inputs
- you are scheduling by priority or by next deadline (Dijkstra, timers, task schedulers)
- you need a median or percentile over a stream

## How it works

**Costs:** `push` and `pop` sift up or down one root-to-leaf path, so they are O(log n) worst case. `peek` is O(1). Building a heap from n items with bottom-up `heapify` is **O(n)**, not O(n log n), because most nodes sit near the bottom and sift only a short distance. Finding or deleting an arbitrary element is O(n) without an extra index.

**Top-k largest:** keep a **min-heap of size k**. For each item, push it, and if the heap grows beyond k, pop the minimum. The root is always the kth largest seen so far, the "weakest" member of the top k, so it is the one to evict. Time O(n log k), space O(k).

**K-way merge:** push the head of each of the k sorted lists. Pop the smallest, emit it, and push the next element from the same list. Time O(N log k) for N total elements, space O(k).

**Running median:** a max-heap `lo` holds the smaller half and a min-heap `hi` holds the larger half. Keep `len(lo)` equal to `len(hi)` or one more.

```python
import heapq

class MedianFinder:
    def __init__(self):
        self.lo = []   # max-heap of the smaller half (values negated)
        self.hi = []   # min-heap of the larger half

    def add(self, x):
        heapq.heappush(self.lo, -x)
        heapq.heappush(self.hi, -heapq.heappop(self.lo))  # move lo's max to hi
        if len(self.hi) > len(self.lo):
            heapq.heappush(self.lo, -heapq.heappop(self.hi))

    def median(self):
        if len(self.lo) > len(self.hi):
            return -self.lo[0]
        return (-self.lo[0] + self.hi[0]) / 2
```

Each `add` is O(log n) and `median` is O(1).

## Costs and tradeoffs

- **Top-k alternatives.** Sorting is O(n log n) and needs all the data. **Quickselect** is O(n) average but O(n²) worst case, needs the whole array in memory, and mutates it. The heap approach works on an unbounded stream in O(k) memory.
- **Heap vs balanced BST.** A BST (or Java's `TreeMap`) also gives min and max in O(log n), plus arbitrary deletion and ordered iteration, at a higher constant factor. A heap is a flat array with good cache behaviour.

**Pitfalls:**
- Python's `heapq` is min-only. Negate values for a max-heap.
- **Tuple ties:** pushing `(priority, obj)` raises a `TypeError` when priorities tie and the objects aren't comparable. Push `(priority, counter, obj)` instead.
- Iterating a heap list does not give sorted order.
- Removing an arbitrary item: use **lazy deletion**. Mark the item dead, and discard it when it reaches the top.
- Picking the wrong heap: "k largest" uses a min-heap of size k, and "k smallest" uses a max-heap.

**Practice:** Kth Largest Element in an Array, Top K Frequent Elements, K Closest Points to Origin, Merge k Sorted Lists, Find Median from Data Stream.

## Where real systems use it

- **Timers and schedulers:** Go's runtime keeps timers in a 4-ary heap. Java's `ScheduledThreadPoolExecutor` uses a heap-based `DelayedWorkQueue`. Python's `asyncio` event loop keeps scheduled callbacks in a `heapq`.
- **Databases:** Postgres plans `ORDER BY … LIMIT k` as a bounded "top-N heapsort" (visible in `EXPLAIN ANALYZE`), and external sorts merge their sorted runs with a heap.
- **LSM storage engines:** RocksDB's merging iterator combines many sorted SSTables and memtables through a heap, which is exactly a k-way merge.
- **Routing:** link-state protocols such as OSPF run Dijkstra, driven by a priority queue.

## What interviewers probe

- "Why is heapify O(n)?" The sum of node heights is O(n).
- "Top-k on 10 billion items that don't fit in memory?" Keep a size-k heap per shard, then merge the shard results, which are themselves heaps of size k.
- "Kth largest: heap or quickselect?" Compare worst-case, average-case and streaming behaviour.
- "Median with deletions, such as a sliding-window median?" Two heaps with lazy deletion, or a sorted container.
- "Implement sift-down" on a raw array.

## Answer

Keep a min-heap capped at size k. For each incoming number, push it, then pop the minimum if the heap holds more than k items. The heap always holds the k largest values seen so far, and its root is the smallest of them, the kth largest overall.

A min-heap is right because the element you need to evict is the weakest of the current top k, and the min-heap puts exactly that element at the root, where removal is O(log k). A max-heap would put the *best* element on top, so you would have to keep all n elements and pop k times. That costs O(n) memory and O(n + k log n) time with heapify.

With the min-heap, time is O(n log k) and space is O(k). That works on unbounded streams and beats sorting whenever k is much smaller than n.
