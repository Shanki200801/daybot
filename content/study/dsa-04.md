---
id: dsa-04
track: dsa
title: Graph traversal: BFS, DFS, topological sort and cycle detection
summary: Most graph questions come down to visiting every node once in a disciplined order. BFS finds shortest paths in unweighted graphs, DFS explores structure, and topological sort orders dependencies while detecting cycles. All run in O(V + E).
question: How does Kahn's algorithm detect a cycle, and how does DFS-based cycle detection differ between directed and undirected graphs?
read: Topological sorting (Wikipedia) | https://en.wikipedia.org/wiki/Topological_sorting
read: Breadth-first search (cp-algorithms) | https://cp-algorithms.com/graph/breadth-first-search.html
---

## The idea

Model the problem as nodes and edges, then pick the traversal whose visiting order matches the question.

**Reach for BFS when:**
- you want the **fewest steps** or edges in an unweighted graph: grid mazes, word ladders, "minimum moves"
- you need level-by-level processing, or a spread from several sources at once (Rotting Oranges)

**Reach for DFS when:**
- you need connected components, flood fill or "count islands"
- you need path enumeration or backtracking
- you need cycle detection, or a topological order from post-order

**Reach for a topological sort when** the input is "prerequisites", "dependencies", "build order" or "can all tasks finish?". It is only defined on a DAG (directed acyclic graph).

## How it works

Use an **adjacency list**. Traversal visits each vertex once and each edge once in a directed graph (twice in an undirected one), so it costs **O(V + E) time** and O(V) space for the visited set and queue or stack. A grid is an implicit graph with O(R × C) vertices.

**BFS:** use a FIFO queue, and mark a node visited **when you enqueue it**. The first time you reach a node is along a shortest path.

**DFS:** use recursion or an explicit stack. In a directed graph, track three states: *unvisited*, *on the current path* (gray) and *done* (black). An edge to a gray node is a **back edge**, which means there is a cycle.

**Kahn's topological sort:** repeatedly remove nodes with in-degree 0.

```python
from collections import deque

def topo_order(n, edges):
    graph = [[] for _ in range(n)]
    indeg = [0] * n
    for u, v in edges:                 # u must come before v
        graph[u].append(v)
        indeg[v] += 1
    queue = deque(i for i in range(n) if indeg[i] == 0)
    order = []
    while queue:
        u = queue.popleft()
        order.append(u)
        for v in graph[u]:
            indeg[v] -= 1
            if indeg[v] == 0:
                queue.append(v)
    return order if len(order) == n else None   # None: there is a cycle
```

The DFS alternative: run DFS from every unvisited node, append each node when it finishes (post-order), and reverse the list.

## Costs and tradeoffs

- BFS memory is proportional to the widest level, which can be O(V). DFS memory is proportional to the deepest path, also O(V) in the worst case.
- BFS shortest paths only hold for **unweighted** edges. With weights use Dijkstra (O((V + E) log V) with a binary heap). With 0 and 1 weights use 0-1 BFS with a deque.
- An adjacency matrix gives O(1) edge lookup but costs O(V²) space and O(V²) traversal. It only pays off for dense graphs.

**Pitfalls:**
- Marking visited on *dequeue* instead of enqueue, so the same node is queued many times.
- `list.pop(0)` in Python is O(n). Use `collections.deque`.
- Recursive DFS on a 1000×1000 grid exceeds Python's default recursion limit of about 1000. Use an explicit stack.
- Forgetting disconnected components: loop over every start node.
- Using a single visited set for directed cycle detection. A node can be visited and finished without being on the current path, so this reports false cycles. You need the gray/black distinction.

**Practice:** Number of Islands, Rotting Oranges, Word Ladder, Clone Graph, Course Schedule, Course Schedule II.

## Where real systems use it

- **Build systems and package managers:** Make and Bazel order work by topologically sorting the dependency graph, and Bazel rejects dependency cycles as errors.
- **Workflow schedulers:** Apache Airflow DAGs are checked for cycles, and tasks run in topological order.
- **Deadlock detection:** Postgres builds a wait-for graph between transactions after `deadlock_timeout` and aborts one transaction if it finds a cycle.
- **Garbage collectors:** the mark phase of mark-and-sweep is a traversal from the roots, and anything unreached is garbage.

## What interviewers probe

- "Why does BFS give shortest paths?" It explores in non-decreasing distance order.
- "Return the actual path, not just the length." Store a parent pointer per node and walk back from the target.
- "Directed vs undirected cycle detection." See the answer below.
- "The graph has a million nodes and a deep chain." Use iterative DFS or BFS.
- "Multiple valid orders: which does Kahn produce?" It depends on queue order. Use a min-heap for the lexicographically smallest order.
- "Bidirectional BFS?" About 2·b^(d/2) nodes explored instead of b^d.

## Answer

Kahn's algorithm only outputs a node once all of its incoming edges have been removed, that is, once its in-degree reaches 0. In a cycle, every node has an incoming edge from another node in the cycle, so none of them ever reaches in-degree 0 and none is output. If the final order contains fewer than V nodes, the graph has a cycle.

With DFS in a **directed** graph, a node that is merely "visited" is not enough evidence. You track three colours: unvisited, in progress (on the current recursion stack) and finished. A cycle exists exactly when you meet an edge to an in-progress node, a back edge. Reaching a finished node is fine: it is a shared descendant, as in a diamond.

In an **undirected** graph every edge is two-way, so you track the parent you came from. A cycle exists when you reach an already-visited node that is not your parent. Union-find also works: an edge whose endpoints already share a root closes a cycle.

Both approaches run in O(V + E).
