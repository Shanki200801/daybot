---
id: dsa-06
track: dsa
title: Monotonic stack and deque, and interval problems
summary: A monotonic stack keeps elements in sorted order by popping anything the new element beats. That answers "next greater" and "largest rectangle" questions in O(n). Interval problems usually start by sorting on start time and then merging or sweeping over events.
question: Why is the monotonic-stack solution to "next greater element" O(n) despite its inner loop, and what invariant does the stack maintain?
read: Minimum stack / Minimum queue (cp-algorithms) | https://cp-algorithms.com/data_structures/stack_queue_modification.html
read: Sweep line algorithm (Wikipedia) | https://en.wikipedia.org/wiki/Sweep_line_algorithm
---

## The idea

**Monotonic stack.** Scan left to right with a stack whose values stay increasing or decreasing. When a new element breaks the order, pop until it fits. Each popped element has just found its "next greater" (or next smaller) element: the newcomer.

**Monotonic deque.** The same idea with removal at both ends. It gives the max or min of a sliding window in O(1) amortised per step.

**Intervals.** Sort by start, then walk once, either merging overlaps or turning intervals into +1 and −1 events and sweeping through them in time order.

**Reach for a monotonic stack or deque when:**
- the question says "next/previous greater/smaller element", "how many days until warmer" or "span"
- you need the nearest bar to the left and right that is shorter than this one (Largest Rectangle in Histogram)
- you need the max or min over every window of size k

**Reach for interval techniques when** the input is a list of `[start, end]` pairs: merging, inserting, "minimum rooms" or "maximum overlap", or free time.

## How it works

```python
def next_greater(nums):
    res = [-1] * len(nums)
    stack = []                         # indices; their values are decreasing
    for i, x in enumerate(nums):
        while stack and nums[stack[-1]] < x:
            res[stack.pop()] = x       # x is the next greater for that index
        stack.append(i)
    return res

def merge(intervals):
    intervals.sort(key=lambda iv: iv[0])
    out = []
    for start, end in intervals:
        if out and start <= out[-1][1]:            # overlaps the last one
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end])
    return out
```

**Complexity:**
- Monotonic stack: each index is pushed once and popped at most once, so O(n) time in total, amortised O(1) per element, with O(n) worst-case space.
- Sliding window maximum: pop smaller values from the back and expired indices from the front, for O(n) total.
- Merge Intervals: O(n log n) for the sort plus an O(n) scan.
- **Sweep line** for maximum overlap (Meeting Rooms II): make `(start, +1)` and `(end, −1)` events, sort them, and track the running sum. That is O(n log n). The equivalent heap approach sorts by start and keeps a min-heap of end times, also O(n log n).

## Costs and tradeoffs

- Stacks and deques give amortised bounds. One step can pop O(n) items, so per-step latency is not constant, but the total over the scan is.
- Interval answers usually depend on the sort, so O(n log n) is the floor unless the input is pre-sorted or the coordinates are small (then use a difference array).
- For dynamic interval sets with many queries, use an **interval tree** or a sorted map rather than re-sorting each time.

**Pitfalls:**
- Store **indices**, not values, on the stack. You usually need distances or widths.
- Strict vs non-strict comparison decides how duplicates behave. Get it wrong and Largest Rectangle double-counts or misses bars.
- Largest Rectangle: push a sentinel height 0 at the end to flush the stack.
- Merge: take `max(end)`, because a later interval can sit fully inside the previous one.
- Touching intervals such as `[1,2]` and `[2,3]`: decide whether they overlap (closed intervals) or not (half-open). In a sweep, sort an end before a start at the same time for half-open meetings.
- Sliding window maximum: compare `deque[0] <= i - k` to expire the front.

**Practice:** Daily Temperatures, Largest Rectangle in Histogram, Sliding Window Maximum, Merge Intervals, Insert Interval, Minimum Number of Arrows to Burst Balloons.

## Where real systems use it

- **Calendars and booking:** free/busy calculation merges busy intervals across calendars. Postgres has range types with a GiST index for overlap (`&&`) queries, and `EXCLUDE` constraints that reject overlapping bookings in the database itself.
- **Linux kernel:** memory-mapping code uses an augmented red-black **interval tree** to find all mappings that overlap a range of file pages.
- **Capacity planning:** "peak concurrent sessions" from start and end logs is a sweep line over events.
- **Computational geometry:** Bentley–Ottmann finds all segment intersections with a sweep line.
- **Monitoring:** a rolling max or min over the last N samples is the monotonic-deque technique.

## What interviewers probe

- "Prove it's O(n)." The push/pop counting argument.
- "Circular array?" (Next Greater Element II) Iterate `2n` times using `i % n`.
- "Meeting Rooms II: heap vs sweep?" Same complexity. The sweep is simpler, and the heap gives room assignments.
- "Intervals arrive one at a time." Keep a sorted map and merge with neighbours on insert.

## Answer

Each index is pushed onto the stack exactly once and popped at most once. The inner while loop only ever pops, so across the whole scan it runs at most n times in total. Together with the n pushes, the work is O(n), amortised O(1) per element, even though a single step can pop many items.

The invariant is that the values of the stacked indices are monotonically decreasing from bottom to top, and every index on the stack has not yet seen a greater element to its right. When a new value `x` arrives, every stacked value smaller than `x` has found its next greater element, which is `x`. They are popped and resolved, and then `x` is pushed, which keeps the stack decreasing. Indices left on the stack at the end have no greater element and keep −1.
