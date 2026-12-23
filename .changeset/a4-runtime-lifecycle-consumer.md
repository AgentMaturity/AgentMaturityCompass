---
"agent-maturity-compass": minor
---

A4 Forge now consumes governed lifecycle and regulatory runtime (preview behind `AMC_A4_PREVIEW=1`).

- A deployed project at Activate consumes the runtime's change records once each, as `amc-runtime`, before the next write on it: a change recorded as passed (inside a change envelope, or no mandatory control invalidated) is a `TUNE` from the deployed release without reopening Adapt; a change it left open (a mandatory invalidated control, or a change outside the envelope, which suspends) is a `REOPEN` to Adapt followed by that `TUNE`.
- An active kill switch that covers the agent holds the project on the freeze path, naming the kill and its incident; `RESUME` is refused until the kill is released and then needs an owner. Break-glass never lifts an A4 hold.
- Adapt readiness gains `memory_policy_retention_floor`: BLOCKED when the memory policy's retention is below the applicable minimum for logs, NOT_EVALUATED when the plan cannot be read. The floors stay experimental until the experts review them.
- The agent package embeds `AgentVersionManifest` under `versionManifest`, with the `manifestDigest` signed row carries; a mismatch refuses the release.
- The deployment approval's effect records activation of an approved agent naming the gate's `binding_digest` (one human decision, two records) and refuses an agent that is neither approved nor active; `RETIRE` of a deployed project retires the agent through the lifecycle check first.
