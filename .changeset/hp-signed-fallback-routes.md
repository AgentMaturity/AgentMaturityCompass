---
"agent-maturity-compass": minor
---

Signed fallback routes (HP-09). A signed preset in `.amc/agents.yaml` may list `fallbacks` (providers and models, in order). `agent-loop run --preset` and chat build and check every listed route before a session opens, and the list is part of the session's composition digest. The run moves to the next route only when the route in use did not take a request after its retry policy gave up (the connection never opened, an HTTP 5xx, or 429), never on a refusal, never back. Each candidate passes the same admission as a first request; one refused by residency, data flow, capability or history replay is passed over with a signed `skip` row. Every move is a signed `NATIVE_ROUTE_FAILOVER` row, shown live and in `amc session show`, and the session verifier refuses a request on a route the run had not switched to.
