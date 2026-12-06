---
id: dsa-08
track: dsa
title: Union-find (disjoint set) with path compression and union by rank
summary: Union-find tracks which items belong to the same group as you keep merging groups. With path compression and union by rank or size, each operation costs O(α(n)) amortised, effectively constant. It is the tool for incremental connectivity, undirected cycle detection and Kruskal's MST.
question: What problem does each of path compression and union by rank solve, and what is the cost per operation with neither, with one, and with both?
read: Disjoint-set data structure (Wikipedia) | https://en.wikipedia.org/wiki/Disjoint-set_data_structure
read: Disjoint Set Union (cp-algorithms) | https://cp-algorithms.com/data_structures/disjoint_set_union.html
---

## The idea

Each group is a tree, and the root is the group's representative. `find(x)` walks up to the root, and `union(a, b)` links one root under the other. Two items are connected exactly when they have the same root.

**Reach for union-find when:**
- edges or "these two are equivalent" facts arrive over time, and you keep asking "are x and y connected?" or "how many groups are there?"
- you need cycle detection in an **undirected** graph: an edge whose endpoints already share a root closes a cycle
- you are building a minimum spanning tree with Kruskal
- you are grouping by a transitive relation: accounts that share an email, equal variables, similar strings

## How it works

```python
class DSU:
    def __init__(self, n):
        self.parent = list(range(n))
        self.rank = [0] * n                # upper bound on tree height
        self.groups = n

    def find(self, x):
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]   # path halving
            x = self.parent[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return False                   # already connected: a cycle edge
        if self.rank[ra] < self.rank[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra               # attach the shorter tree under the taller
        if self.rank[ra] == self.rank[rb]:
            self.rank[ra] += 1
        self.groups -= 1
        return True
```

**Union by rank (or size)** always hangs the smaller tree under the larger, so a tree of height h has at least 2^h nodes. Height stays ≤ log2 n, and `find` is O(log n) worst case.

**Path compression** makes every node visited during a `find` point closer to the root: directly at it in full compression, or at its grandparent in the **path halving** used above. Later finds on those nodes become almost free.

**Complexities for a sequence of m operations on n elements:**
- **Neither:** trees can degenerate into chains, so a single `find` costs O(n).
- **Union by rank only:** O(log n) per operation, worst case.
- **Path compression only:** O(log n) amortised per operation.
- **Both:** O(m α(n)) total, so **O(α(n)) amortised** per operation. Here α is the inverse Ackermann function, at most 4 for any n that could exist (Tarjan, 1975). Individual operations can still take O(log n). The bound is amortised.

Space is O(n). With string or tuple keys, map them to integer ids with a dict first, or use a dict-based `parent`.

## Costs and tradeoffs

- **No deletion or splitting.** Union-find only merges. Removing edges needs offline tricks, such as processing in reverse, or a different structure (a dynamic connectivity structure, or BFS again).
- **Undirected only.** It cannot detect cycles in a directed graph, because a shared root doesn't imply a directed path. Use DFS colouring or Kahn's algorithm there.
- It answers *whether* two items are connected, not *how*. For an actual path, use BFS or DFS.
- Compared with BFS/DFS on a static graph, the cost is similar (O(V + E) vs nearly O(E α)). Union-find wins when edges arrive one at a time and queries are interleaved with them.

**Pitfalls:**
- Comparing `parent[a] == parent[b]` instead of `find(a) == find(b)`.
- Linking `parent[a] = b` instead of linking the *roots*.
- Recursive `find` hitting Python's recursion limit before compression flattens the tree. Iterative halving avoids this.
- Decrementing the group count even when `union` finds the two items already connected.

**Practice:** Number of Provinces, Redundant Connection, Accounts Merge, Satisfiability of Equality Equations, Most Stones Removed with Same Row or Column, Min Cost to Connect All Points (via Kruskal).

## Where real systems use it

- **Kruskal's MST** in network design and clustering: sort edges by weight, and add an edge if `union` succeeds. The cost is O(E log E), dominated by the sort.
- **Type inference:** Hindley–Milner implementations, as in ML and OCaml compilers, unify type variables using union-find.
- **Image processing:** connected-component labelling, as in OpenCV's `connectedComponents`, uses union-find to merge provisional labels in its two-pass algorithms.
- **Identity resolution:** merging customer records that share an email, phone or device is union-find over records.

## What interviewers probe

- "Why is it nearly constant?" Name both optimisations and α(n). You don't need to prove the bound.
- "Rank vs size?" Both give O(log n) height. Size is handy when you also need component sizes.
- "Is it worst-case O(α(n))?" No, it is amortised.
- "Can you support 'disconnect'?" Not directly. Discuss reversing the operations offline.
- "Number of Islands II (cells added over time)?" Union with the 4 neighbours on each add, then report the group count.

## Answer

**Union by rank** (or size) fixes the shape of the trees. Without it, unions can create a chain of length n, making `find` O(n). Always attaching the shorter tree under the taller keeps height at most log2 n, so with rank alone each operation is O(log n) worst case.

**Path compression** fixes repeated long walks. After a `find`, the nodes on the path point at (or nearer to) the root, so later finds are short. With compression alone, operations are O(log n) amortised.

With neither, each operation can cost O(n). With both together, a sequence of m operations takes O(m α(n)) time, so each is O(α(n)) amortised, where α is the inverse Ackermann function, at most 4 in practice. That is effectively constant but still amortised: a single operation can cost more.
