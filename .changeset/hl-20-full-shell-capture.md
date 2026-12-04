---
"agent-maturity-compass": minor
---

When a `bash` call's output passes the cap of 64,000 bytes per stream, AMC now keeps the whole output (both streams, up to 8 MiB) as an encrypted spill object, after the same secret redaction the visible result gets. The result's first and last lines name it: `[amc: full output kept, locator=<locator>, <N> bytes; read with session.spill_read]`, or `first 8388608 of <N> bytes kept` past 8 MiB. If the copy cannot be kept, the dropped-output notice says `full output not kept (<reason>)`. The confined shell's notice now states the cap, as the host shell's does. Nothing is kept in protected-data mode or for a background job's shell.
