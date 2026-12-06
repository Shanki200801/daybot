---
id: dsa-07
track: dsa
title: Dynamic programming: spotting it, defining state, top-down vs bottom-up
summary: Dynamic programming is recursion over choices where the same subproblems keep coming back, so you solve each one once and store the result. The hard part is choosing a state that captures exactly what the future depends on. Memoising and tabulating are two ways to evaluate the same recurrence.
question: How do you recognise that a problem needs DP, and how do you go from a recursive solution to an O(1)-space bottom-up one? Use House Robber as the example.
read: Dynamic programming (Wikipedia) | https://en.wikipedia.org/wiki/Dynamic_programming
read: functools.cache (Python docs) | https://docs.python.org/3/library/functools.html#functools.cache
---

## The idea

DP applies when a problem has two properties:
- **Optimal substructure:** the best answer is built from the best answers to smaller subproblems.
- **Overlapping subproblems:** naive recursion solves the same subproblem many times. Without that, you have plain divide and conquer, like merge sort.

**Reach for DP when:**
- the question asks for a **count** ("number of ways"), an **optimum** ("min cost", "max profit", "longest") or **feasibility** ("can you…") over sequences of choices
- you can describe a solution as "at step i, choose A or B" and the choices interact
- greedy looks tempting but you can find a counterexample
- there are two strings or arrays to compare

## How it works

A four-step recipe:
1. **State:** the smallest set of parameters that fully describes a subproblem. Usual suspects are an index `i`, a pair `(i, j)` over two strings, remaining capacity, or "holding a stock or not". Ask: *what does the rest of the decision depend on?*
2. **Recurrence:** express `f(state)` through smaller states, one term per choice.
3. **Base cases:** the smallest states, plus invalid states that return infinity or 0.
4. **Order and answer:** which states must be computed first, and which state is the final answer.

**Complexity = number of states × work per transition.** Coin Change has `amount` states with `len(coins)` transitions each, so it is O(amount × coins).

```python
from functools import cache

def coin_change_top_down(coins, amount):
    @cache
    def best(rem):                         # fewest coins summing to rem
        if rem == 0:
            return 0
        if rem < 0:
            return float("inf")
        return 1 + min(best(rem - c) for c in coins)
    ans = best(amount)
    return -1 if ans == float("inf") else ans

def coin_change_bottom_up(coins, amount):
    dp = [0] + [float("inf")] * amount     # dp[a] = fewest coins for a
    for a in range(1, amount + 1):
        for c in coins:
            if c <= a:
                dp[a] = min(dp[a], dp[a - c] + 1)
    return -1 if dp[amount] == float("inf") else dp[amount]
```

**Top-down (memoisation)** is the recursion plus a cache. It is easy to write straight from the recurrence, and it only computes states that are actually reached. Its costs are call overhead and stack depth. The top-down version above recurses about `amount` deep, which passes Python's default limit of about 1000 frames for large amounts.

**Bottom-up (tabulation)** fills a table in dependency order. It has no recursion, it has better constants, and it allows **space optimisation**. When row `i` only reads row `i−1`, keep two rows, or a handful of variables.

## Costs and tradeoffs

- Memory is O(number of states) unless you roll the table. Two strings of length 10^4 give 10^8 cells: roll the rows, at the cost of path reconstruction.

**Pitfalls:**
- Greedy can look right and still be wrong. Coins `[1, 3, 4]` with amount 6: greedy takes 4+1+1 (3 coins), but 3+3 needs only 2.
- The state is missing information, for example a cooldown day or "how many transactions are left". The symptom is a recurrence that needs to "remember" something.
- In 0/1 knapsack with a 1-D array, iterate capacity **downwards**, or items get reused.
- Combinations vs permutations: in Coin Change II, put coins in the outer loop to count combinations. Swapping the loops counts ordered sequences.
- Lists and other mutable values can't be cache keys. Use tuples or indices.

**Practice:** Climbing Stairs, House Robber, Coin Change, Longest Increasing Subsequence, Longest Common Subsequence, Edit Distance, Word Break.

## Where real systems use it

- **Query planners:** System R introduced DP over join orders. Postgres searches join orders exhaustively with DP until the number of tables reaches `geqo_threshold` (default 12), then switches to a genetic optimiser.
- **Diff tools:** `diff` and `git diff` compute a shortest edit script with Myers' algorithm, a refinement of the edit-distance DP.
- **Fuzzy matching:** Postgres's `fuzzystrmatch` extension provides Levenshtein distance, and spell checkers rank suggestions by edit distance.
- **Typesetting:** TeX's Knuth–Plass line breaking chooses breakpoints for a whole paragraph with DP.
- **Bioinformatics:** Needleman–Wunsch and Smith–Waterman sequence alignment are textbook DPs.

## What interviewers probe

- "What's your state, and why is it enough?"
- "What's the complexity?" States × transitions.
- "Can you reduce space?"
- "Now return the actual path or items, not just the value."
- "Why doesn't greedy work here?" Give a counterexample.
- "LIS in better than O(n²)?" Patience sorting with binary search gives O(n log n).

## Answer

Suspect DP when the problem asks for a count, an optimum or feasibility over a sequence of interacting choices, greedy has a counterexample, and a brute-force recursion would revisit the same arguments. Confirm it by writing the recursion and seeing repeated subproblems.

For House Robber, the state is the index `i`. Let `f(i)` be the most you can steal from houses `0..i`. At house `i` you either skip it, getting `f(i−1)`, or rob it, getting `nums[i] + f(i−2)`. So `f(i) = max(f(i−1), nums[i] + f(i−2))`, with `f(−1) = f(−2) = 0`.

The plain recursion is exponential. Memoising it gives O(n) time and O(n) space, including the recursion stack. Bottom-up, you fill `f` from left to right. Since each entry reads only the previous two, you keep just two variables, `prev2` and `prev1`, and update them per house: `cur = max(prev1, x + prev2)`, then shift. The result is O(n) time and O(1) space.
