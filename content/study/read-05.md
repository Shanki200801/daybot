---
id: read-05
track: read
title: Stripe on idempotency: making retries safe
summary: Networks fail in ways that leave a client unsure whether its request took effect. Stripe's answer is the idempotency key: the client tags each operation with a unique id, retries with the same id, and the server guarantees the side effect happens once. Clients retry with exponential backoff and jitter.
question: A client sends POST /charges, and the connection drops before any response arrives. Explain why a naive retry is dangerous, how an Idempotency-Key fixes each possible failure case, and what the server must store to make that work.
read: Designing robust and predictable APIs with idempotency (Stripe, 2017) | https://stripe.com/blog/idempotency
read: Brandur Leach, Implementing Stripe-like Idempotency Keys in Postgres | https://brandur.org/idempotency-keys
---

## The idea

The post, written by Brandur Leach in 2017, starts from a blunt fact: **networks are unreliable**. When a client calls a remote API, three kinds of failure leave it unsure what happened:

1. The connection fails **before reaching the server**. Nothing happened.
2. The call fails **midway** through the server's work, leaving that work in limbo.
3. The server **succeeds**, but the connection breaks before the client gets the response.

Only the first case is obviously safe to retry. In the other two, a blind retry of "charge this card $20" might charge it twice. Not retrying might leave the system inconsistent. The post's answer is to make operations **idempotent**: callable any number of times while side effects happen only once.

## How it works

**HTTP semantics are not enough.** `GET`, `PUT` and `DELETE` are idempotent by specification. Putting the same resource twice leaves the same state. But a `POST` that creates a charge is not, and that is exactly the operation where a duplicate costs money.

**Idempotency keys.** The client generates a unique id for each logical operation, such as a random string or UUID, and sends it with the request. Stripe accepts it on mutating `POST` endpoints in an `Idempotency-Key` header:

```bash
curl https://api.stripe.com/v1/charges \
  -u sk_test_...: \
  -H "Idempotency-Key: AGJ6FJMkGQIpHUTX" \
  -d amount=2000 \
  -d currency=usd
```

If the request fails in an ambiguous way, the client **retries with the same key**. The server uses the key to work out which case it is in:

- **Never seen the key:** the first attempt didn't arrive, so process the request normally.
- **Seen the key, work incomplete:** the first attempt failed midway. If the partial work ran in an ACID transaction that rolled back, simply redo it. Otherwise recover the saved state and continue from there.
- **Seen the key, work complete:** return the **stored result** of the original request without executing anything again.

So the server must persist, keyed by idempotency key, the request's progress and its final response.

**Retry responsibly.** Idempotency makes retries safe, but retries can still hurt a struggling server. The post recommends:

- **Exponential backoff:** after the n-th failure, wait time proportional to `2^n`, so retries slow down as failures continue.
- **Jitter:** add randomness to each wait so that thousands of clients that failed at the same moment don't all retry at the same moment. That synchronised wave is a **thundering herd**.

Stripe's Ruby library does all of this automatically: it generates idempotency keys and retries with increasing, jittered backoff.

**The three rules.** The post closes with three principles:

- **Handle failures consistently.** Clients retry remote operations instead of giving up and leaving state inconsistent.
- **Handle failures safely.** Use idempotency and idempotency keys so retries can't double-apply.
- **Handle failures responsibly.** Use exponential backoff and jitter, and don't pile load onto a degraded server.

## Costs and tradeoffs

- **Server-side storage.** Every keyed request needs a durable record of its key, its progress and its response. That is extra writes and a retention policy to decide on, since keys can't be kept forever.
- **Concurrency.** Two requests with the same key can arrive at the same time. The server must lock or use a unique constraint so only one executes and the other waits or gets a conflict error.
- **Key misuse.** Reusing a key with different parameters is a client bug. A careful server rejects it instead of returning an unrelated stored result.
- **External side effects** (calling a card network, sending an email) can't be rolled back by your database transaction. The companion post handles this by splitting work into **atomic phases** with saved **recovery points**, so a retry resumes after the last completed phase.
- **Client discipline.** The key must be generated once per logical operation and reused on retries. A new key per attempt defeats the whole scheme.

## Where real systems use it

- **Payments APIs** generally accept a client-supplied idempotency key or request id, following Stripe's lead.
- **The IETF's HTTPAPI working group** has a draft standardising an `Idempotency-Key` header.
- **Message consumers** apply the same idea with deduplication tables keyed by message id, because at-least-once delivery means duplicates will arrive.
- **Raft** uses the same trick inside consensus: clients tag commands with serial numbers so a retried command isn't applied twice.

## What interviewers probe

- **"Design a payment system", "design an order API" or "design a transfer between accounts".** You are expected to bring up idempotency keys unprompted.
- **Where the key lives and how it's checked.** A table with a unique constraint on `(account, key)`, storing status and response, written in the same transaction as the business change where possible.
- **The in-flight case.** What does a duplicate request see while the first is still running? Usually it waits, or it gets `409 Conflict` and retries later.
- **Retry storms.** Explain backoff, jitter, retry budgets and circuit breakers, and why fixed-interval retries synchronise clients.

## Answer

The client can't tell which failure happened. The request may never have arrived, may have failed midway, or may have **succeeded with the response lost**. Retrying a non-idempotent `POST /charges` in the last case charges the customer twice.

With an **Idempotency-Key**, the client generates a unique key once for this charge and sends the same key on every retry. The server looks it up:

- **Unknown key:** the original never arrived, so process the charge normally.
- **Known and incomplete:** the original failed midway. Retry the work if the partial changes rolled back atomically, or resume from saved state.
- **Known and complete:** return the **saved response** without charging again.

To support this, the server must durably store, per key, the request's state or progress and the final response (status and body). It also needs a uniqueness guarantee on the key, so two concurrent retries can't both execute. Retries should use **exponential backoff with jitter** so they don't overload a recovering server.
