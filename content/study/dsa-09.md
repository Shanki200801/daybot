---
id: dsa-09
track: dsa
title: Tries and prefix search for autocomplete
summary: A trie stores strings character by character along tree edges, so every key sharing a prefix shares a path. Lookups and prefix checks cost O(L) in the key length, whatever the number of keys, which makes tries the natural fit for autocomplete and longest-prefix matching.
question: How would you design autocomplete that returns the 5 most popular completions for a typed prefix, and what does each design choice cost?
read: Trie (Wikipedia) | https://en.wikipedia.org/wiki/Trie
read: Radix tree (Wikipedia) | https://en.wikipedia.org/wiki/Radix_tree
---

## The idea

A trie (prefix tree) is a tree where each edge is a character. Each node marks whether a complete word ends there. "car", "cart" and "care" share the nodes for `c → a → r`. A hash set answers "is this exact word present?". A trie also answers "which words start with this?" and "what is the longest stored prefix of this string?".

**Reach for a trie when:**
- you have many queries by **prefix**: startsWith, autocomplete, "count words with prefix"
- you need **longest prefix match**: routing tables, URL routers, dictionary word replacement
- you are searching a grid or text for *many* words at once (Word Search II), so you walk the trie instead of searching each word separately
- you are doing wildcard matching on characters ("b.d") against a dictionary
- for XOR maximisation, a **binary trie** over the bits of integers (Maximum XOR of Two Numbers in an Array)

## How it works

```python
class TrieNode:
    __slots__ = ("children", "is_word")
    def __init__(self):
        self.children = {}
        self.is_word = False

class Trie:
    def __init__(self):
        self.root = TrieNode()
    def insert(self, word):
        node = self.root
        for ch in word:
            node = node.children.setdefault(ch, TrieNode())
        node.is_word = True
    def _walk(self, prefix):
        node = self.root
        for ch in prefix:
            node = node.children.get(ch)
            if node is None:
                return None
        return node
    def search(self, word):
        node = self._walk(word)
        return node is not None and node.is_word
    def starts_with(self, prefix):
        return self._walk(prefix) is not None
```

**Complexity:**
- `insert`, `search` and `starts_with` are **O(L)** for a key of length L, independent of the number of keys n.
- Listing all completions of a prefix is O(P + size of the subtree below it).
- Space is O(total characters inserted) nodes, in the worst case with no shared prefixes. Each node also pays for its child map: a fixed 26-slot array is fast but wasteful, while a dict is compact but slower.

**Compressed tries (radix or Patricia trees)** merge chains of single-child nodes into one edge labelled with a substring. That cuts the node count to O(n) and saves a lot of memory for sparse key sets.

## Costs and tradeoffs

- **Trie vs hash set:** both are O(L) for exact lookup, because hashing also reads every character. The trie adds prefix queries, at a higher memory cost and with more pointer chasing.
- **Trie vs sorted array:** binary search over sorted strings finds the prefix range in O(L log n) with far less memory, which is a fine answer when the data is static.
- **Memory** is the usual reason not to use a naive trie in production. Use radix trees, ternary search trees, or finite-state transducers (FSTs), which share suffixes as well as prefixes.

**Pitfalls:**
- Forgetting `is_word`. "app" is a prefix of "apple" but not a word unless it was inserted.
- Deletion: clear `is_word`, then prune nodes on the way back up that have no children and are not word ends.
- Word Search II: remove or mark words once found, and prune empty branches, or you get duplicates and timeouts.
- Unicode: a 26-array assumes `a–z`. Use a dict otherwise.

**Practice:** Implement Trie (Prefix Tree), Design Add and Search Words Data Structure, Search Suggestions System, Replace Words, Word Search II.

## Where real systems use it

- **IP routing:** Linux's IPv4 forwarding table (`fib_trie`) is a level-compressed trie used for longest-prefix match on destination addresses.
- **HTTP routers:** Go's `httprouter`, and Gin, which builds on it, match paths with a radix tree.
- **Linux page cache:** cached pages of a file are indexed by offset in a radix tree, now wrapped by the XArray API.
- **Redis** stores Streams in a radix tree (its `rax` implementation).
- **Ethereum** stores account state in a Merkle Patricia trie.
- **Search engines:** Lucene uses FSTs, a compact cousin of the trie, for its terms index and its suggesters.

## What interviewers probe

- "Complexity in terms of what?" Key length L, not n.
- "How much memory, and how do you shrink it?" Radix compression, dict children, FSTs.
- "Delete a word."
- "Top-k suggestions fast." See the answer below.
- "Millions of users and a huge dictionary?" Shard by prefix, cache hot prefixes, and rebuild offline from query logs.

## Answer

Build a trie of the candidate phrases, with a popularity count at each word-ending node. The naive query walks the prefix in O(P), then searches the whole subtree, collecting counts and keeping the best 5 in a size-5 min-heap. That costs O(P + S log 5), where S is the subtree size, and S is huge for short prefixes like "a".

The standard improvement is to **precompute the top 5 at every node**. On insert or on a popularity update, walk the word's path and refresh each ancestor's top-5 list. A query is then O(P + 5) with no subtree search. The costs are extra memory (5 references per node) and slower writes, O(L × 5) per update. That is why real systems rebuild the structure offline from query logs in periodic batches rather than updating it on every keystroke.

To save memory, use a radix tree or an FST. To scale out, cache the hot short prefixes and shard by first characters.
