---
id: dsa-05
track: dsa
title: Binary search, including binary search on the answer
summary: Binary search halves a search space whenever you can ask a yes/no question whose answers form a block of false followed by a block of true. That space can be array indices, or the range of possible answers to an optimisation problem.
question: What property must hold before you can binary search on the answer, and how would you use it to solve Capacity To Ship Packages Within D Days?
read: Binary search (Wikipedia) | https://en.wikipedia.org/wiki/Binary_search
read: bisect: Array bisection algorithm (Python docs) | https://docs.python.org/3/library/bisect.html
---

## The idea

Binary search is not really about sorted arrays. It is about a **monotonic predicate**: over some ordered range, `ok(x)` is false, false, …, true, true. You find the boundary in O(log range) evaluations by discarding the half that cannot contain it.

**Reach for it when:**
- the input is sorted, or sorted with a twist (rotated, or the peak of a bitonic array), and you need better than O(n)
- the question says "minimum X such that…" or "maximum X such that…"
- "minimise the largest" or "maximise the smallest" (Split Array Largest Sum)
- checking a *candidate* answer is easy, but constructing the optimum directly is hard

## How it works

Use one template and reason about it with an **invariant**: the answer always stays inside `[lo, hi]`.

```python
def first_true(lo, hi, ok):
    """Smallest x in [lo, hi] with ok(x) True.
    Requires ok to be monotone (F..F T..T) and ok(hi) to be True."""
    while lo < hi:
        mid = (lo + hi) // 2      # rounds down, so mid < hi
        if ok(mid):
            hi = mid              # mid might be the answer; keep it
        else:
            lo = mid + 1          # mid is definitely not the answer
    return lo

# Koko Eating Bananas: the slowest speed that finishes within h hours.
def min_eating_speed(piles, h):
    hours = lambda k: sum((p + k - 1) // k for p in piles)
    return first_true(1, max(piles), lambda k: hours(k) <= h)
```

**Binary search on the answer:**
1. Find the answer range `[lo, hi]`, where `lo` is surely too small or the minimum possible, and `hi` surely works.
2. Write `ok(candidate)`, usually a greedy O(n) feasibility check.
3. Confirm monotonicity: if a candidate works, every larger candidate also works.
4. Total cost: **O(cost(ok) × log(hi − lo))**.

Searching a plain sorted array is the same template with `ok(i) = nums[i] >= target`, which gives a lower bound (Python's `bisect_left`).

**Rotated sorted array:** at any `mid`, one half is sorted. Check whether the target lies inside that sorted half's range, and go there or to the other half. That is O(log n) for distinct values. Duplicates can force O(n), since `nums[lo] == nums[mid] == nums[hi]` hides which half is sorted.

## Costs and tradeoffs

- O(log n) needs **random access**. On a linked list it degrades to O(n).
- For search on the answer, the range matters more than n. log2(10^9) is about 30 iterations, so the check dominates.
- Keeping a changing array sorted costs O(n) per insert; use a balanced tree or B-tree instead.

**Pitfalls:**
- **Infinite loops:** `lo = mid` combined with `mid = (lo + hi) // 2` never progresses when `hi = lo + 1`. If you need `lo = mid`, round up: `mid = (lo + hi + 1) // 2`.
- **Overflow** in Java, C or C++: `(lo + hi) / 2` overflows for large ints. Use `lo + (hi - lo) / 2`. Joshua Bloch's 2006 post showed this bug had sat in the JDK's `Arrays.binarySearch` for years.
- Mixing inclusive `[lo, hi]` and half-open `[lo, hi)` conventions in one function.
- A predicate that is not actually monotone. The search returns *some* boundary, and it will be wrong.
- Floating-point answers: loop a fixed number of times (say 100) instead of testing `lo < hi`.

**Practice:** Binary Search, Find First and Last Position of Element in Sorted Array, Search in Rotated Sorted Array, Koko Eating Bananas, Capacity To Ship Packages Within D Days, Split Array Largest Sum.

## Where real systems use it

- **`git bisect`** binary searches the commit history for the commit that introduced a bug. The predicate is "is this commit bad?", and it is monotone if the bug persists once introduced.
- **B-tree indexes** binary search the sorted keys *inside* each page on the way down. Postgres's nbtree does this per page.
- **Kafka** finds a message by offset by binary searching a segment's sparse offset index, then scanning a short distance in the log.
- **SSTables** in RocksDB and LevelDB binary search a sorted block index to find the right data block.

## What interviewers probe

- "Why does your loop terminate?" The interval strictly shrinks every iteration.
- "Find the first or last occurrence." Lower bound vs upper bound.
- "Why those `lo` and `hi`?" Justify both bounds.
- "Prove the predicate is monotone." Usually one sentence: more capacity can't need more days.
- "Complexity?" O(n log S), where S is the value range.

## Answer

The property is **monotonic feasibility**: there is a threshold, every candidate on one side is feasible, and every candidate on the other side is not. You also need a feasibility check cheaper than solving the problem outright, then you binary search the candidate range for the boundary.

For Capacity To Ship Packages Within D Days, the candidate is the ship capacity C.
- `lo = max(weights)`, because a ship must carry the heaviest package.
- `hi = sum(weights)`, because then everything ships in one day.
- `ok(C)` loads packages greedily in order, starts a new day when the next package won't fit, and checks that the day count is ≤ D. That is O(n).
- It is monotone because a larger capacity never needs more days.

The smallest C with `ok(C)` true is the answer. The total is O(n log(sum(weights))) time and O(1) extra space.
