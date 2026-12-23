---
"agent-maturity-compass": major
---

`amc plugin registry init` and `amc bench registry init` make a new registry only. In a folder that already holds one they stop and change nothing; use `rotate-key` to change its key. For a plugin registry, `init`, `publish` and `rotate-key` now work one after another, and `publish` refuses a list that `index.sig` does not admit under `registry.pub`. A key change that is refused leaves no new key file. The clients and `verify` of both registries read an entry only from inside the registry.
