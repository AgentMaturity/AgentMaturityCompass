---
"agent-maturity-compass": minor
---

When a `bash` call's output passes the cap of 64,000 bytes per stream, AMC now keeps the output (up to 2 MiB) as an encrypted spill object with a stdout section and a stderr section, each redacted on its own in a worker thread that stops after 5 seconds. The result's first and last lines name it: `[amc: full output kept, locator=<locator>, <N> bytes; read with session.spill_read]`, with `kept <M> bytes` added when part was cut. If the copy cannot be kept, the dropped-output notice says `full output not kept (<reason>)`. The confined shell's notice now states the cap, as the host shell's does. Nothing is kept in protected-data mode or past 64 MiB of kept copies in a session. `amc session replay-request <id> --run` says when a kept copy is missing or altered.
