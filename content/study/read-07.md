---
id: read-07
track: read
title: Raft: understandable consensus
summary: Raft is a consensus algorithm designed above all to be understandable. It splits the problem into leader election, log replication and safety. A single strong leader per term appends commands to a replicated log, and an entry commits once a majority stores it.
question: In a five-node Raft cluster, why can't a node with a stale log become leader, and why may a new leader not mark an entry from an earlier term as committed just because a majority now stores it?
read: In Search of an Understandable Consensus Algorithm (Extended Version), Ongaro and Ousterhout | https://raft.github.io/raft.pdf
read: The Raft site, with an interactive visualisation and implementations | https://raft.github.io/
---

## The idea

Consensus lets a group of servers agree on a sequence of commands even when some of them crash. It is the core of replicated state machines: if every server applies the same log in the same order, they all end in the same state. Paxos was the standard answer, and it was notoriously hard to understand and implement.

Diego Ongaro and John Ousterhout designed Raft with **understandability** as the primary goal. In a user study with 43 students at two universities, 33 answered questions about Raft better than questions about Paxos. Raft gives the same guarantees as Paxos-family protocols and is closest to Viewstamped Replication.

## How it works

**Roles and terms.** Each server is a **follower**, a **candidate** or the **leader**. Time is divided into numbered **terms**, each starting with an election, and terms act as a logical clock. A server that sees a higher term steps down to follower, and requests with a stale term are rejected. The two main RPCs are `RequestVote` and `AppendEntries`, which doubles as the heartbeat.

**Leader election.** Followers expect regular heartbeats. If a follower hears nothing within its **election timeout**, it becomes a candidate, increments the term, votes for itself and requests votes. A server grants at most one vote per term, first come first served, subject to the log check below. A candidate with votes from a **majority** becomes leader. Timeouts are randomised (the paper uses 150–300ms as an example) so that usually one server times out first and wins before others start, which avoids repeated split votes.

**Log replication.** Raft has a **strong leader**: entries flow only from leader to followers. The leader appends a client command to its log and sends `AppendEntries` to everyone. Each request includes the index and term of the entry just before the new ones. A follower rejects it if its log doesn't contain that entry. The leader then backs up (decrements `nextIndex` for that follower) and retries until the logs match, and the follower overwrites any conflicting suffix. Once an entry is stored on a majority, the leader marks it **committed**, applies it to its state machine and tells followers through later messages.

**Safety properties** (Figure 3 in the paper):

- **Election Safety:** at most one leader per term.
- **Leader Append-Only:** a leader never overwrites or deletes its own entries.
- **Log Matching:** if two logs have an entry with the same index and term, they are identical up to that index.
- **Leader Completeness:** a committed entry is present in every later leader's log.
- **State Machine Safety:** no two servers apply different entries at the same index.

**The election restriction.** A voter refuses its vote if its own log is **more up-to-date** than the candidate's. It compares the term of the last entry first, and if the terms are equal, the length of the log.

**Committing entries from earlier terms.** A leader commits by counting replicas **only for entries from its current term**. Older entries commit indirectly when a later current-term entry commits (see Figure 8 and the Answer).

**Timing.** Raft stays live when `broadcastTime ≪ electionTimeout ≪ MTBF`.

**Membership changes** use **joint consensus**: during the transition, decisions need majorities of both the old and new configurations. **Log compaction** uses **snapshots** of the state, sent to followers that fall too far behind.

**Clients.** Commands carry unique serial numbers, so a retried command isn't executed twice. For **linearizable reads**, a new leader first commits a no-op entry, and it confirms it is still leader with a round of heartbeats to a majority before answering.

## Costs and tradeoffs

- **Majority quorum.** Five nodes tolerate two failures. Each write waits for a majority to acknowledge.
- **Single leader.** All writes go through one node, which caps write throughput per group. Large systems run many Raft groups, one per shard.
- **Unavailable during elections.** Writes stall for about an election timeout after a leader fails, and a minority partition can't make progress at all.
- **Reads aren't free.** Linearizable reads need a leadership check. Reading from followers risks stale data.

## Where real systems use it

- **etcd** (and therefore Kubernetes' control plane) and **Consul** use Raft directly.
- **CockroachDB, TiKV/TiDB and YugabyteDB** run one Raft group per range or tablet.
- **Kafka's KRaft mode** replaces ZooKeeper with a Raft-based metadata quorum.

## What interviewers probe

- **When you need consensus.** Leader election, locks, configuration and strongly consistent metadata, usually through etcd, ZooKeeper or a database that embeds it.
- **Why odd cluster sizes.** A 4-node cluster tolerates the same single failure as a 3-node one.
- **Split brain.** Terms and majority votes guarantee at most one effective leader. A stale leader's writes can't commit.
- **Write path latency.** Leader append plus a majority acknowledgement, which is why cross-region Raft is slow.
- **Contrast with Dynamo.** Leaderless, available and eventually consistent, versus leader-based, consistent and unavailable in a minority partition.

## Answer

**Stale logs can't win.** A candidate needs votes from a majority (3 of 5). Every committed entry is already stored on a majority. Any two majorities overlap, so at least one voter holds every committed entry. Under the **election restriction**, that voter refuses its vote to a candidate whose log is less up-to-date, judged by last-entry term and then by length. So only a candidate holding all committed entries can win. That is **Leader Completeness**.

**Counting replicas for old-term entries isn't safe.** An entry from an earlier term may sit on a majority without being committed. If the current leader crashes, a server holding a different entry with a **higher last term** can still win an election, because the election restriction compares last-entry terms. It would then overwrite that "majority" entry (the scenario in Figure 8). So Raft lets a leader commit by counting replicas **only for entries from its current term**. Once such an entry commits, every earlier entry is committed with it through the **Log Matching** property.
