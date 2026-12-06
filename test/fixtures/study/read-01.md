---
id: read-01
track: read
title: The Dynamo paper
summary: How Amazon built a highly available key-value store that stays writable during failures.
question: What does Dynamo give up to stay always writable?
read: Dynamo (2007) | https://example.com/dynamo.pdf
---

## The idea

Availability first, *eventual* consistency second.

## Answer

Strong consistency: concurrent writes can conflict and are reconciled later with vector clocks.
