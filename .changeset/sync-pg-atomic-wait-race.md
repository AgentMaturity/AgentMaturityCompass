---
"agent-maturity-compass": patch
---

Fix a race in `SyncPgClient` where a delayed `Atomics.notify` from a previous fast query could wake the next query's `Atomics.wait` before its reply arrived, causing a false `PostgresUnavailableError: no reply within 10000 ms` under load. `SyncPgClient` now tags each call with a monotonic sequence number, loops `Atomics.wait` until that sequence number is published or the deadline expires, and allocates a fresh `SharedArrayBuffer` per worker.
