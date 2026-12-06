---
id: dsa-02
track: dsa
title: Two pointers and sliding window
summary: Two indices move through a sequence in one direction, which turns many O(n²) pair and subarray searches into O(n). It works only when moving a pointer has a predictable, monotonic effect on the thing you are measuring.
question: The variable-size sliding window has a while loop nested inside a for loop. Why is it still O(n), and when does the pattern stop working?
read: Two Pointers (USACO Guide) | https://usaco.guide/silver/two-pointers
---

## The idea

Instead of checking every pair `(i, j)`, you keep two indices and move each one forward only. The total movement is bounded by `2n`, so the whole scan is linear. There are three common shapes:
- **Opposite ends**: `left = 0`, `right = n-1`, moving inward. Typical inputs are a sorted array and a target sum, or palindromes.
- **Sliding window**: both pointers move left to right and enclose a contiguous range that grows on the right and shrinks on the left.
- **Fast and slow**: one pointer moves twice as fast. Uses include cycle detection, finding the middle of a linked list, and in-place compaction such as removing duplicates.

**Reach for it when:**
- the input is sorted, or sorting it does not lose what you need
- the question asks about a *contiguous* subarray or substring: "longest", "shortest" or "count of" with a constraint
- the constraint is **monotonic**: if a window is invalid, every larger window containing it is also invalid, or the reverse
- you need O(1) extra space on an array or linked list

## How it works

The variable-size window template: grow on the right, then shrink on the left *while* the window is invalid, and record the answer once the window is valid again.

```python
def longest_with_at_most_k_distinct(s, k):
    count = {}
    left = best = 0
    for right, ch in enumerate(s):
        count[ch] = count.get(ch, 0) + 1
        while len(count) > k:            # invalid: shrink from the left
            out = s[left]
            count[out] -= 1
            if count[out] == 0:
                del count[out]
            left += 1
        best = max(best, right - left + 1)
    return best
```

**Complexity.** Each index enters the window once, when `right` passes it, and leaves at most once, when `left` passes it. The inner loop therefore runs at most n times *in total* across the whole scan, so the algorithm is O(n) time. This is an amortised argument over the whole run, not per iteration. Space is O(alphabet) or O(k).

For a "shortest valid window" question, such as Minimum Window Substring, flip it: record the answer *inside* the shrink loop, while the window is still valid.

For opposite ends, the argument is **elimination**. In Container With Most Water, the shorter line limits the area. Moving the taller line inward can never help, because width shrinks and height stays capped, so you move the shorter one. Each step rules out one line for good.

## Costs and tradeoffs

- Sorting first costs O(n log n) and loses original indices. Two Sum on an unsorted array is better done with a hash map in O(n).
- 3Sum is sort plus a two-pointer scan per element, O(n²). That is the bound interviewers expect; no substantially faster general algorithm is known.

**Pitfalls:**
- **Negative numbers break sum windows.** With negatives, growing a window can lower the sum, so the monotonic property is gone. Use prefix sums and a hash map instead (Subarray Sum Equals K).
- Using `if` instead of `while` to shrink, which leaves the window invalid.
- Off-by-one errors: window length is `right - left + 1`.
- "Exactly k" is not monotonic. Compute `atMost(k) - atMost(k - 1)` (Subarrays with K Different Integers).
- Duplicates in 3Sum: skip equal neighbours for both the anchor and the pointers.
- Fixed-size windows: add the incoming element and drop the outgoing one; don't recompute.

**Practice:** Longest Substring Without Repeating Characters, Minimum Window Substring, Longest Repeating Character Replacement, 3Sum, Container With Most Water.

## Where real systems use it

- **Merge join.** Postgres's Merge Join walks two inputs sorted on the join key with one pointer each. Merge sort's merge step does the same.
- **TCP flow control** uses a sliding window of unacknowledged bytes: the sender's window advances as acknowledgements arrive.
- **Rate limiters** often use a sliding-window log or counter, keeping only the events inside the last N seconds and evicting from the old end.
- **Stream processors** such as Flink and Kafka Streams offer sliding windows for time-based aggregations.

## What interviewers probe

- "Prove it's O(n)." Each pointer only moves forward, so the total work is bounded by 2n.
- "Why can you move the shorter side?" The elimination argument above.
- "What if the array has negative numbers?" Recognise that the window breaks and switch to prefix sums.
- "Detect a cycle in a linked list and find where it starts." Floyd's algorithm: once fast and slow meet, reset one pointer to the head, then move both one step at a time. They meet at the start of the cycle.

## Answer

The inner while loop only advances `left`, and `left` never moves backwards or past `right`. Over the whole run `left` advances at most n times and `right` exactly n times, so there are at most 2n pointer moves in total. Each move does O(1) work with a hash map or count array. So the scan is O(n) overall, even though one outer iteration can shrink many times.

The pattern needs a monotonic validity condition: shrinking a valid window keeps it valid, or growing an invalid window keeps it invalid. It breaks when that fails, most commonly with sum constraints on arrays that contain negative numbers, and also with "exactly k" conditions. Use prefix sums with a hash map for the first, and `atMost(k) - atMost(k-1)` for the second.
