---
id: dsa-01
track: dsa
title: Hash maps & <the> two-sum pattern
summary: Trade memory for time: remember what you have seen so each lookup is O(1).
question: Why does two-sum with a hash map run in O(n) and not O(n²)?
read: Hash table | https://en.wikipedia.org/wiki/Hash_table
---

## The idea

Store each value as you pass it, then ask the map whether the **complement** is already there.

## How it works

```ts
const seen = new Map<number, number>();
for (const [i, x] of nums.entries()) {
  if (seen.has(target - x)) return [seen.get(target - x), i];
  seen.set(x, i);
}
```

## Answer

Each element is visited once and every map operation is O(1) on average, so the loop is linear.
