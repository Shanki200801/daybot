---
id: dsa-10
track: dsa
title: LRU and LFU caches: hash map plus doubly linked list
summary: An LRU cache gets O(1) get, put and evict by combining a hash map, which finds a node, with a doubly linked list, which keeps nodes in recency order. LFU adds one list per frequency and a pointer to the minimum frequency, and stays O(1).
question: Why does an O(1) LRU cache need both a hash map and a doubly linked list, and how does an O(1) LFU cache extend the design?
read: Cache replacement policies (Wikipedia) | https://en.wikipedia.org/wiki/Cache_replacement_policies
read: Key eviction (Redis docs) | https://redis.io/docs/latest/develop/reference/eviction/
---

## The idea

A cache with fixed capacity must pick a **victim** when it is full.
- **LRU** (least recently used) evicts the entry untouched for the longest. It bets that recent use predicts future use.
- **LFU** (least frequently used) evicts the entry with the fewest accesses, breaking ties by recency. It bets that popular items stay popular.

**Reach for this design when:**
- the question is literally "design an LRU/LFU cache" with O(1) operations, which is very common
- you need a structure with O(1) lookup *and* O(1) reordering or removal of arbitrary items

## How it works

**LRU:** a hash map from key to node, and a doubly linked list ordered from most recent (head) to least recent (tail). Sentinel head and tail nodes remove the edge cases.
- `get`: look up the node, unlink it, push it to the front.
- `put`: update or create the node and push it to the front. If over capacity, unlink `tail.prev` and delete its key from the map.

```python
class Node:
    def __init__(self, key=None, val=None):
        self.key, self.val, self.prev, self.next = key, val, None, None

class LRUCache:
    def __init__(self, capacity):
        self.cap, self.map = capacity, {}
        self.head, self.tail = Node(), Node()        # head.next is the MRU entry
        self.head.next, self.tail.prev = self.tail, self.head
    def _unlink(self, n):
        n.prev.next, n.next.prev = n.next, n.prev
    def _push_front(self, n):
        n.prev, n.next = self.head, self.head.next
        self.head.next.prev = n
        self.head.next = n
    def get(self, key):
        n = self.map.get(key)
        if n is None:
            return -1
        self._unlink(n)
        self._push_front(n)
        return n.val
    def put(self, key, val):
        if key in self.map:
            self._unlink(self.map[key])
        n = self.map[key] = Node(key, val)
        self._push_front(n)
        if len(self.map) > self.cap:
            lru = self.tail.prev
            self._unlink(lru)
            del self.map[lru.key]
```

Every operation is O(1): expected time for the hash map, worst case for the list. Space is O(capacity). Outside interviews, Python's `OrderedDict` (`move_to_end`, `popitem(last=False)`) and Java's access-ordered `LinkedHashMap` with `removeEldestEntry` are ready-made LRUs.

**LFU in O(1)** (Shah, Mitra and Matani, 2010):
- a map from key to `(value, freq)`
- a map from `freq` to an insertion-ordered list of keys with that frequency (an `OrderedDict` per frequency, or a doubly linked list)
- `min_freq`, the smallest frequency currently present
- On access, move the key from list `f` to list `f+1`. If list `f` is now empty and `f == min_freq`, set `min_freq = f+1`.
- On inserting a new key, evict the oldest key in `min_freq`'s list if full, insert the new key with `freq = 1`, and set `min_freq = 1`.

All of these are O(1).

## Costs and tradeoffs

- **Why doubly linked?** Removing a node from the middle needs its predecessor. A singly linked list would need an O(n) walk.
- **Why store the key in the node?** Eviction starts from the tail and must delete the map entry.
- **LRU weakness:** one large scan flushes the hot set.
- **LFU weakness:** once-popular items linger unless counts decay, and new items are evicted too easily.
- **Concurrency:** every `get` *writes* to the list, so a naive thread-safe LRU serialises reads behind one lock.

**Pitfalls:** forgetting to refresh recency when `put` updates an existing key; capacity 0; not resetting `min_freq` to 1 on insert; evicting before checking whether the key already exists.

**Practice:** LRU Cache, LFU Cache, All O'one Data Structure, Insert Delete GetRandom O(1).

## Where real systems use it

- **Redis** `maxmemory-policy` offers `allkeys-lru`, `allkeys-lfu` and others, but they are **approximated**. Redis samples a few keys (`maxmemory-samples`, default 5) and evicts the best candidate instead of keeping a global list. Its LFU uses a small probabilistic counter that decays over time (`lfu-decay-time`).
- **Memcached** uses a segmented LRU (hot, warm and cold queues).
- **Linux page cache** approximates LRU with active and inactive lists, and with the multi-generational LRU (MGLRU) added in kernel 6.1.
- **Postgres's** buffer pool deliberately uses **clock-sweep**, a cheap LRU approximation, rather than an exact LRU list.
- **Caffeine** (Java) uses W-TinyLFU: a small LRU window plus frequency-based admission.

## What interviewers probe

- "Why not just a hash map?" No ordering. "Why not just a list?" O(n) lookup.
- "Make it thread-safe." A global lock, then sharding, then approximation.
- "Add TTLs." Lazy expiry on read plus a periodic sweep, or a min-heap of expiry times.
- "Exact or approximate LRU in production?" Redis's sampling, and clock.

## Answer

LRU needs two different O(1) abilities. The first is finding the entry for a key, which a hash map provides in expected O(1). The second is moving an arbitrary entry to the "most recent" end and removing the "least recent" one, which needs an ordered structure where unlinking a known node is O(1). A doubly linked list provides that, because a node has pointers to both neighbours. `get` finds the node via the map and relinks it at the head. `put` inserts at the head and, over capacity, removes the tail node and deletes its stored key from the map. A map alone has no order; a list alone needs O(n) search.

O(1) LFU keeps the key → node map and replaces the single list with a map from frequency → recency-ordered list, plus a `min_freq` pointer. An access moves the key from list `f` to list `f+1` and bumps `min_freq` if list `f` was the minimum and is now empty. An insert resets `min_freq` to 1. Eviction removes the least recent key from the `min_freq` list. Every step is O(1).
